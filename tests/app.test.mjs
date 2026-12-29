// Uses the app like a person would:
//   node app.test.mjs OUT_DIR photo.dng [looks|controls|files]    (all by default)
// Leaves screenshots and the saved files in OUT_DIR for tests/files.py.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU, IPHONE, serve, watch } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [out, dng, only] = process.argv.slice(2), part = (n) => !only || only === n;
const { server, missing, url } = serve();
const browser = await chromium.launch(GPU);
const context = await browser.newContext(IPHONE);
const outside = watch(context);
// Stand in for the iOS share sheet and keep what it was given.
await context.addInitScript(() => {
  navigator.canShare = () => true;
  navigator.share = async ({ files }) => { window.shared = files[0]; };
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let bad = 0;
const check = (ok, text) => { bad += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
/** Mean brightness, and a fingerprint of the picture on screen. */
const look = () => page.evaluate(() => {
  const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let s = 0, h = 0;
  for (let i = 0; i < d.length; i += 4) { s += d[i] + d[i + 1] + d[i + 2]; h = (h * 31 + d[i] + 256 * d[i + 1] + 65536 * d[i + 2]) | 0; }
  return { mean: s / d.length * 4 / 3, hash: h, w: c.width, h: c.height };
});
const settled = () => page.waitForFunction(() => window.app?.settled && document.getElementById('note').hidden, null, { timeout: 60000 });
/** Act, then wait for the picture that belongs to the new settings. */
async function after(act) { await act(); await settled(); return look(); }
const slide = (v) => page.evaluate((x) => { const r = document.getElementById('range'); r.value = x; r.dispatchEvent(new Event('input')); }, v);
const tab = (n) => page.click(`#tabs [data-tab=${n}]`);

await page.goto(url);
await page.waitForURL('**/pocket-darkroom/web/');
if (part('controls')) await shot('1-welcome');
// Choose the photo while the app is still loading, as on a slow connection.
await page.route('**/data/tables.json', async (r) => { await new Promise((k) => setTimeout(k, 1500)); await r.continue().catch(() => {}); });
await page.reload({ waitUntil: 'commit' });
await page.setInputFiles('#file', dng);
await page.waitForFunction(() => window.app?.info, null, { timeout: 60000 });
await page.unrouteAll({ behavior: 'ignoreErrors' });
await settled();
const first = await look();
check(await page.textContent('#match') === 'Matches spektrafilm', 'defaults are labelled as matching spektrafilm');
if (part('controls')) await shot('2-developed');

if (part('controls')) {
// Everything a thumb needs is reachable and big enough.
const small = await page.$$eval('footer > *, #tabs button, #film button', (b) => b.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent));
check(!small.length, `touch targets are at least 44 points high ${small}`);
check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('footer').getBoundingClientRect().bottom <= innerHeight), 'everything fits the screen');

const cmp = await page.locator('#compare').boundingBox();
await page.mouse.move(cmp.x + 20, cmp.y + 20);
await page.mouse.down();
const before = await look();
await shot('3-before');
await page.mouse.up();
check(before.hash !== first.hash && (await look()).hash === first.hash, 'hold to compare shows the original and comes back');
}

if (part('looks')) {
const names = await page.$$eval('#film button', (b) => b.map((e) => e.dataset.value));
const seen = new Set([first.hash]);
for (const n of names.slice(1)) seen.add((await after(() => page.click(`#film [data-value=${n}]`))).hash);
check(names.length === 16 && seen.size === 16, `${seen.size} films give ${seen.size} different pictures`);
await after(() => page.click('#film [data-value=kodak_vision3_500t]'));
await tab('paper');
await shot('4-paper');
check(/2383.*suggested/.test(await page.textContent('#paper button:first-child')), 'the paper meant for the film is marked');
const papers = await page.$$eval('#paper button', (b) => b.map((e) => e.dataset.value));
await tab('film');
await after(() => page.click('#film [data-value=kodak_portra_400]'));
await tab('paper');
const p2 = new Set();
for (const n of [...papers.slice(1), papers[0]]) p2.add((await after(() => page.click(`#paper [data-value=${n}]`))).hash);
check(papers.length === 8 && p2.size === 8 && p2.has(first.hash), '8 papers give 8 different pictures, and the default comes back unchanged');
}

if (part('controls')) {
await tab('ev');
const up = await after(() => slide(3)), top = await page.textContent('#value');
await shot('5-exposure');
const down = await after(() => slide(-4)), low = await page.textContent('#value');
check(top === '+1 EV' && low === '−1⅓ EV' && down.mean < first.mean && first.mean < up.mean, `exposure: ${low} mean ${down.mean.toFixed(0)}, 0 mean ${first.mean.toFixed(0)}, ${top} mean ${up.mean.toFixed(0)}`);
check(await page.textContent('#match') === 'Adjusted', 'a changed setting is labelled as adjusted');
check((await after(() => page.click('#reset'))).hash === first.hash, 'reset gives exactly the default picture again');
for (const [t, v] of [['grain', 200], ['halation', 500]]) {
  await tab(t);
  check((await after(() => slide(v))).hash !== first.hash && (await after(() => page.click('#reset'))).hash === first.hash, `${t} slider changes the picture and resets`);
}
await tab('grain');
}

if (part('files')) {
// Actual pixels, moved off centre.
await page.click('#zoom');
await settled();
const st = await page.locator('#stage').boundingBox();
await page.mouse.move(st.x + 250, st.y + 200); await page.mouse.down(); await page.mouse.move(st.x + 180, st.y + 150, { steps: 4 }); await page.mouse.up();
await settled();
await shot('6-actual-pixels');
const crop = await page.evaluate(() => {
  const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  return { box: window.app.zoom, w: c.width, h: c.height, orientation: window.app.info.orientation ?? 1, data: Array.from(d.filter((_, i) => i % 4 < 3)) };
});
fs.writeFileSync(path.join(out, 'crop.json'), JSON.stringify(crop));
await page.click('#zoom');
await settled();
check((await look()).hash === first.hash, 'leaving actual pixels returns to the same picture');

async function save(format) {
  await page.click('#save');
  if (format === 'jpeg') await shot('7-save');
  await page.click(`#${format}`);
  await page.waitForSelector('#share:not([hidden])', { timeout: 200000 });
  if (format === 'jpeg') await shot('8-ready');
  await page.click('#share');
  await page.waitForFunction(() => window.shared);
  const f = await page.evaluate(async () => {
    const s = window.shared, b = new Uint8Array(await s.arrayBuffer());
    window.shared = null;
    let t = '';
    for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768));
    return { name: s.name, type: s.type, data: btoa(t) };
  });
  const body = Buffer.from(f.data, 'base64');
  fs.writeFileSync(path.join(out, `saved.${format}`), body);
  check(!(await page.isVisible('#sheet')), `${format} went to the share sheet: ${f.name}, ${f.type}, ${(body.length / 1e6).toFixed(1)} MB`);
}
await save('jpeg');
await save('tiff');
await page.click('#save'); await page.click('#jpeg');
await page.waitForTimeout(400);
await page.click('#close');
await page.waitForTimeout(1500);
await tab('ev');
const again = await after(() => slide(1));
check(again.hash !== first.hash && !(await page.isVisible('#sheet')) && await page.isHidden('#note'), 'a cancelled save leaves the app working');

// A wrong file explains itself, and the app recovers.
await page.setInputFiles('#file', { name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400)]) });
await page.waitForSelector('#note.bad:not([hidden])');
check(/JPEG, not a DNG/.test(await page.textContent('#note-text')), `wrong file: ${(await page.textContent('#note-text')).slice(0, 90)}`);

await page.click('#about');
await page.waitForFunction(() => document.body.dataset.offline === 'yes', null, { timeout: 60000 });
await shot('9-about');
for (const h of await page.$$eval('#info a', (a) => a.map((e) => e.href))) if (h.startsWith('http://localhost')) check((await page.request.get(h)).ok(), `link works: ${h.split('/web/')[1]}`);
await page.click('#info-close');
check(await page.$eval('meta[name=robots]', (m) => m.content === 'noindex'), 'search engines are asked not to index the page');
// Chrome's verdict on whether the app can be installed.
const cdp = await context.newCDPSession(page);
const { installabilityErrors: ie } = await cdp.send('Page.getInstallabilityErrors');
check(!ie.length, `installable ${ie.map((e) => e.errorId)}`);

// No network at all: the server is gone.
server.closeAllConnections(); server.close();
await context.setOffline(true);
await page.goto(`${url}web/`);
await page.setInputFiles('#file', dng);
await page.waitForFunction(() => window.app?.info, null, { timeout: 60000 });
await settled();
check((await look()).hash === first.hash, 'offline: starts, opens the photo and gives the same picture');
const c200 = await after(() => page.click('#film [data-value=fujifilm_c200]'));
check(c200.hash !== first.hash, 'offline: a film that was never used before works');
await page.goto(`${url}web/test.html`);
await page.waitForFunction(() => window.ready);
check(true, 'offline: the speed test page opens');
}

check(!missing.length, `nothing is missing ${missing}`);
check(!outside.length, `no request left the device ${outside}`);
check(!errors.length, `no script errors ${errors}`);
await browser.close();
process.exit(bad ? 1 : 0);
