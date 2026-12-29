// Drives the real page: node page.test.mjs OUT_DIR file.dng... | synthetic
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out, ...files] = process.argv.slice(2);
const web = path.resolve(import.meta.dirname, '../web');
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm' };
const outside = [];
const server = http.createServer((q, r) => {
  const f = path.join(web, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f)) { r.statusCode = 404; r.end(); return; }
  r.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
  fs.createReadStream(f).pipe(r);
}).listen(0);
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 2 });
page.on('request', (r) => { if (!/^(http:\/\/localhost|blob:)/.test(r.url())) outside.push(r.url()); });
page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
await page.goto(`http://localhost:${server.address().port}/`);
let bad = 0;
for (const f of files) {
  const name = path.basename(f, '.dng');
  if (f === 'synthetic') await page.click('#synth');
  else {
    await page.setInputFiles('#file', f);
    await page.setChecked('#save', true);
    await page.click('#go');
  }
  await page.waitForFunction(() => /Finished|Stopped/.test(document.getElementById('status').textContent), null, { timeout: 3000000 });
  const report = await page.evaluate(() => window.lastReport());
  bad += report.startsWith('ERROR');
  console.log(`=== ${name}\n${report}\n`);
  await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
  if (f !== 'synthetic' && !report.startsWith('ERROR')) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download a')]);
    await dl.saveAs(path.join(out, `${name}.tif`));
  }
}
console.log(outside.length ? `FAIL requests left the device: ${outside}` : 'ok   no request left the device');
await browser.close();
server.close();
process.exit(bad || outside.length ? 1 : 0);
