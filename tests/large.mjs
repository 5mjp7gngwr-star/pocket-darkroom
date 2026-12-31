// How long does a 48 MP save take in the app, and how much memory, with and without camera effects?
//   node large.mjs photo48.dng [effect+effect ...]      e.g. none toy pinhole toy+leak+square
// Each in a fresh app. Times on a computer without a graphics chip say only how they compare.
import { createRequire } from 'node:module';
import { GPU, IPHONE, serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [dng, ...sets] = process.argv.slice(2), { server, url } = serve(), browser = await chromium.launch(GPU);
for (const set of sets) {
  const context = await browser.newContext({ ...IPHONE, acceptDownloads: true }), page = await context.newPage();
  await context.addInitScript(() => { navigator.canShare = () => false; });
  const settled = () => page.waitForFunction(() => window.app?.settled && document.getElementById('note').hidden, null, { timeout: 120000 });
  await page.goto(`${url}web/`); await page.setInputFiles('#file', dng); await page.waitForFunction(() => window.app?.info, null, { timeout: 120000 }); await settled();
  await page.click('#tabs [data-tab=camera]');
  for (const n of set.split('+')) if (n !== 'none') { await page.click(`#effects [data-effect=${n}]`); await settled(); }
  const was = await page.evaluate(() => window.app.memory);
  await page.click('#save'); await page.click('#jpeg');
  const t = performance.now();
  await page.click('#fast'); await page.waitForSelector('#download:not([hidden])', { timeout: 3000000 });
  const m = await page.evaluate(() => window.app.memory), sum = (o) => (o.gpu + o.wasm + o.js) / 1e6, i = await page.evaluate(() => window.app.info);
  console.log(`${set.padEnd(20)} ${i.width} x ${i.height}: ${((performance.now() - t) / 1000).toFixed(0)} s, ${sum(was).toFixed(0)} MB before, ${sum(m).toFixed(0)} MB at most (GPU ${(m.gpu / 1e6).toFixed(0)}, WebAssembly ${(m.wasm / 1e6).toFixed(0)}, JavaScript ${(m.js / 1e6).toFixed(0)})`);
  await context.close();
}
await browser.close(); server.closeAllConnections(); server.close();
