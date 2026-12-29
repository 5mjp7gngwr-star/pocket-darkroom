// Drives the speed test page: node page.test.mjs OUT_DIR file.dng... | synthetic
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU, serve, watch } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out, ...files] = process.argv.slice(2);
const { server, missing, url } = serve();
const browser = await chromium.launch(GPU);
const page = await browser.newPage({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 2 });
const outside = watch(page.context());
page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
await page.goto(`${url}web/test.html`);
await page.waitForFunction(() => window.ready);
for (const h of await page.$$eval('footer a', (a) => a.map((e) => e.href))) {
  if (h.startsWith('http://localhost') && !(await page.request.get(h)).ok()) missing.push(h);
}
let bad = 0;
for (const f of files) {
  const name = path.basename(f, '.dng');
  if (f === 'synthetic') await page.click('#synth');
  else {
    await page.setInputFiles('#file', f);
    await page.selectOption('#save', 'tiff');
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
// A page killed mid-run must explain itself on the next visit.
await page.click('#synth');
await page.waitForFunction(() => /Developing/.test(document.getElementById('status').textContent), null, { timeout: 300000 });
await page.reload();
await page.waitForFunction(() => window.ready);
const cut = await page.evaluate(() => window.lastReport());
const told = /cut off/.test(cut) && /Developing/.test(cut) && await page.isVisible('#copy');
bad += !told;
console.log(`${told ? 'ok  ' : 'FAIL'} interrupted run is reported\n${cut}`);
bad += missing.length;
console.log(missing.length ? `FAIL missing: ${missing}` : 'ok   every path resolves under /pocket-darkroom/');
console.log(outside.length ? `FAIL requests left the device: ${outside}` : 'ok   no request left the device');
await browser.close();
server.close();
process.exit(bad || outside.length ? 1 : 0);
