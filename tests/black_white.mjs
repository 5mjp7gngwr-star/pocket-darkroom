// The cases of tests/black_white.py in the fast engine: node black_white.mjs DIR
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU, serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = path.resolve(process.argv[2]), jobs = JSON.parse(fs.readFileSync(path.join(dir, 'jobs.json'))).filter((j) => !j.exact);
const { server, url } = serve(), browser = await chromium.launch(GPU), page = await browser.newPage();
await page.route('**/in/*', (r) => r.fulfill({ body: fs.readFileSync(path.join(dir, decodeURIComponent(r.request().url().split('/').at(-1)))) }));
await page.route('**/out/*', (r) => { fs.writeFileSync(path.join(dir, path.basename(r.request().url())), r.request().postDataBuffer()); r.fulfill({ body: '' }); });
await page.goto(`${url}web/NOTICE.txt`);
await page.evaluate(async (jobs) => {
  const lab = await import('./lab.js'), { Engine } = await import('./engine.js'), { tablesFor } = await import('./tables.js');
  await lab.load();
  const e = await Engine.create('.'), images = {};
  for (const j of jobs) {
    const [h, w] = j.shape, name = `${j.image}.f32`;
    images[name] ??= new Float32Array(await (await fetch(`/in/${encodeURIComponent(name)}`)).arrayBuffer());
    const [cal, data] = await tablesFor(j.film, 'ilford_mgrc_deluxe_grade2');
    e.setCalibration({ ...cal, printNorm: cal.printNorm * 10 ** (j.light ?? 0), gray: cal.gray && !j.tint }, data);
    let got;
    await e.render(lab.arraySource(w, h, images[name]), { pixelUm: j.um, core: Math.max(w, h), profile: false, ev: j.ev, halation: !!(j.halation || j.print), halationAmount: j.halation,
      grain: !!j.grain, glare: j.glare, tap: j.tap, asFloat: !j.bytes }, (t) => { got = t.data; });
    await fetch(`/out/${j.id}.fast`, { method: 'POST', body: new Uint8Array(got.buffer) });
  }
}, jobs);
await browser.close();
server.closeAllConnections(); server.close();
console.log(jobs.length, 'cases');
