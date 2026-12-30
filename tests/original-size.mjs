// Time and memory of Original mode in a browser.
//   node original-size.mjs PHOTO.dng OUT_DIR 3 [6 12]
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { IPHONE, serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [photo, out, ...sizes] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const { server, url } = serve(), browser = await chromium.launch();
for (const size of sizes) { // a fresh page each time: Python's memory never shrinks
  const context = await browser.newContext({ ...IPHONE, acceptDownloads: true }), page = await context.newPage();
  await page.goto(`${url}web/original/`);
  await page.waitForFunction(() => /^Ready|Stopped/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
  await page.setInputFiles('#file', photo);
  await page.selectOption('#size', size);
  await page.click('#go:enabled');
  await page.waitForFunction(() => /^Finished|Stopped/.test(document.querySelector('#status').textContent), null, { timeout: 560000 });
  console.log(`== ${size} MP\n${await page.evaluate(() => window.lastReport())}`);
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  await d.saveAs(`${out}/${size}.jpg`);
  await context.close();
}
await browser.close();
server.close(); server.closeAllConnections();
