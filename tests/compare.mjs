// Render every reference case with the browser engine in headless Chromium.
//   node compare.mjs DIR      (after reference.py DIR)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const dir = path.resolve(process.argv[2]);
const web = path.resolve(import.meta.dirname, '../web');
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm', '.json': 'application/json', '.txt': 'text/plain' };
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (q.method === 'POST') {
    const f = fs.createWriteStream(path.join(dir, path.basename(u)));
    q.pipe(f).on('finish', () => r.end());
    return;
  }
  const f = u.startsWith('/ref/') ? path.join(dir, path.basename(u)) : path.join(web, u === '/' ? 'index.html' : u);
  if (!fs.existsSync(f)) { r.statusCode = 404; r.end(); return; }
  r.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(r);
}).listen(0);
const origin = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
const page = await browser.newPage();
page.on('console', (m) => console.log(m.text()));
await page.goto(`${origin}/NOTICE.txt`);
const cases = JSON.parse(fs.readFileSync(path.join(dir, 'cases.json')));
const more = process.argv[3] === 'more'; // extra cases: seams are covered by the main set
await page.evaluate(async ([cases, more]) => {
  const lab = await import('/lab.js'), { Engine } = await import('/engine.js'), { tablesFor } = await import('/tables.js');
  await lab.load();
  const e = await Engine.create('');
  const images = {};
  let film;
  const save = (n, d) => fetch(`/${n}`, { method: 'POST', body: d });
  for (const c of cases) {
    const key = `${c.film}/${c.print}`;
    if (film !== key) e.setCalibration(...await tablesFor(c.film, c.print ?? 'kodak_portra_endura'));
    film = key;
    images[c.image] ??= new Float32Array(await (await fetch(`/ref/${c.image}.f32`)).arrayBuffer());
    const src = lab.arraySource(c.w, c.h, images[c.image]);
    const opt = { pixelUm: c.um, grain: c.grain, glare: false, asFloat: true, profile: false,
      halation: c.spatial, unsharp: c.spatial, ev: c.ae ? src.meter() : c.ev ?? 0, halationAmount: c.halation ?? 1, grainAmount: c.grainAmount ?? 1 };
    const run = async (core, extra) => {
      const full = new Float32Array(c.w * c.h * 3);
      const r = await e.render(src, { ...opt, core, ...extra }, ({ x, y, w, h, data }) => {
        for (let j = 0; j < h; j++) full.set(data.subarray(j * w * 3, (j + 1) * w * 3), ((y + j) * c.w + x) * 3);
      });
      return [full, r];
    };
    // The grain reference switches coupler diffusion off through its size.
    if (!c.spatial) e.cal.dirDiffusion = { sizeUm: 0, tailUm: 0, tailWeight: 0.06 };
    const [a, ra] = await run(4096);
    await save(`out${c.id}.f32`, a);
    if (!more && (c.id < 3 || (c.grain && c.id < 7))) {
      const [b, rb] = await run(256);
      await save(`tiled${c.id}.f32`, b);
      console.log(`case ${c.id}: ${rb.tiles} tiles, margin ${rb.margin}`);
    }
    if (!c.spatial) film = null;
  }
}, [cases, more]);
await browser.close();
server.close();
