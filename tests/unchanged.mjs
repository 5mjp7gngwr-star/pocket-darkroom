// Is the fast engine's output still that of another version, byte for byte?
//   node unchanged.mjs OLD_CHECKOUT photo.dng      every colour film, every paper, all controls, both file types,
//                                                  and the black and white films the other version has
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [old, dng] = process.argv.slice(2), roots = [path.resolve(old, 'web'), path.resolve(import.meta.dirname, '../web')];
const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const gray = Object.entries(JSON.parse(fs.readFileSync(path.join(roots[0], 'data/tables.json'))).films).filter(([, f]) => f.bw).map(([k]) => k);
async function run(root) {
  const server = http.createServer((q, r) => {
    const f = q.url === '/photo' ? dng : path.join(root, decodeURIComponent(q.url.split('?')[0]));
    if (!fs.existsSync(f)) { r.statusCode = 404; r.end(); return; }
    r.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'text/plain');
    fs.createReadStream(f).pipe(r);
  }).listen(0);
  const browser = await chromium.launch(GPU), page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/NOTICE.txt`);
  const out = await page.evaluate(async (gray) => {
    const lab = await import('/lab.js'), { Engine } = await import('/engine.js'), { tablesFor, catalogue } = await import('/tables.js'), { Writer } = await import('/output.js');
    await lab.load();
    const e = await Engine.create(''), all = await catalogue(), raw = new Uint8Array(await (await fetch('/photo')).arrayBuffer());
    const hash = async (a) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', a))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    const photo = lab.dngSource((o, n) => raw.slice(o, o + n), raw.length), small = await photo.overview(360), src = lab.arraySource(small.width, small.height, small.data);
    const o = { 'raw photo': await hash(small.data), metering: String(small.ev) };
    const films = Object.keys(all.films).filter((f) => !all.films[f].bw), papers = Object.keys(all.papers).filter((p) => !all.papers[p].bw);
    const looks = [...films.map((f) => [f, all.films[f].paper ?? papers[0], {}]), ...papers.map((p) => ['fujifilm_pro_400h', p, {}]),
      ...[{ ev: small.ev + 1 }, { ev: small.ev - 2 }, { grainAmount: 2 }, { grain: false }, { halationAmount: 5 }, { halationAmount: 0 }].map((l) => ['kodak_gold_200', papers[0], l]),
      ...gray.flatMap((f) => [{}, { pixelUm: 4.34 }, { pixelUm: 25 }, { ev: small.ev + 1 }, { grainAmount: 2 }, { grain: false }, { halationAmount: 5 }, { halationAmount: 0 }].map((l) => [f, all.films[f].paper, l]))];
    for (const [f, p, l] of looks) {
      e.setCalibration(...await tablesFor(f, p));
      let d;
      await e.render(src, { ev: small.ev, core: 360, pixelUm: 9, profile: false, ...l }, (t) => { d = t.data; });
      o[`${f} on ${p} ${JSON.stringify(l)}`] = await hash(d);
    }
    for (const type of ['jpeg', 'tiff']) {
      const w = new Writer(type, 640, 320, 320, photo.info);
      const c = 320, win = { x: 0, y: 0, w: 640, h: 320 };
      const part = lab.arraySource(640, 320, photo.region(0, 0, 640, 320));
      await e.render(part, { ev: small.ev, core: c, profile: false, pixelUm: 8 }, (t) => { w.add(t); });
      o[`${type} file`] = await hash(await w.finish().arrayBuffer());
      w.free();
    }
    return o;
  }, gray);
  await browser.close();
  server.closeAllConnections(); server.close();
  return out;
}
const [a, b] = await Promise.all(roots.map(run)), names = Object.keys(a), wrong = names.filter((n) => a[n] !== b[n]);
for (const n of wrong) console.log(`FAIL ${n}: ${a[n]} became ${b[n]}`);
const looks = names.filter((n) => / on /.test(n));
console.log(`${wrong.length ? 'FAIL' : 'ok  '} fast engine: ${names.length - wrong.length} of ${names.length} results identical to the earlier version, byte for byte (${new Set(looks.map((n) => n.split(' ')[0])).size} films, ${looks.length} pictures, ${new Set(looks.map((n) => a[n])).size} of them different from each other)`);
process.exit(wrong.length || names.length !== Object.keys(b).length ? 1 : 0);
