// Uses the app like a person would:
//   node app.test.mjs OUT_DIR photo.dng [looks|controls|zoom|keep|bw|bw2|bw3|files]    (all by default)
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
const look = () => page.evaluate(async () => {
  await new Promise((k) => { requestAnimationFrame(() => requestAnimationFrame(k)); });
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
check(await page.isVisible('#match') && await page.textContent('#recipe') === 'Portra 400 · Portra Endura · 0 EV', `the top shows the recipe: ${await page.textContent('#recipe')}, and that it matches spektrafilm`);
if (part('controls')) await shot('2-developed');

if (part('controls')) {
// Everything a thumb needs is reachable and big enough.
const small = await page.$$eval('footer > *, #tabs button, #film button', (b) => b.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent));
check(!small.length, `touch targets are at least 44 points high ${small}`);
check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('footer').getBoundingClientRect().bottom <= innerHeight), 'everything fits the screen');

const cmp = await page.locator('#compare').boundingBox();
check(await page.isHidden('#private'), 'no Private tab warning in a normal tab');
check(await page.evaluate(() => [...document.querySelectorAll('button, .button')].every((b) => getComputedStyle(b).userSelect === 'none')), 'no button text can be selected');
{ // A finger, as on the phone: the touch is claimed, and holding still works.
  const c = await context.newCDPSession(page), at = [{ x: cmp.x + 20, y: cmp.y + 20 }];
  await page.evaluate(() => document.addEventListener('touchstart', (e) => { window.claimed = e.defaultPrevented; }, { passive: true }));
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
  await page.waitForTimeout(900);
  const held = await look(), claimed = await page.evaluate(() => window.claimed);
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  check(claimed && held.hash !== first.hash && (await look()).hash === first.hash, 'hold to compare by touch, without the text magnifier');
}
{
  const p = await context.newPage(); // as Safari answers in a Private tab
  await p.addInitScript(() => { navigator.storage.getDirectory = () => Promise.reject(new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError')); });
  await p.goto(page.url());
  await p.waitForSelector('#private:not([hidden])');
  await p.screenshot({ path: `${out}/14-private.png` });
  check(await p.isVisible('#private'), 'Private tab warning');
  await p.close();
}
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
check(names.length === 26 && seen.size === 26, `${seen.size} films give ${seen.size} different pictures`);
await after(() => page.click('#film [data-value=fujifilm_velvia_100]'));
await tab('paper');
await shot('4-slide');
check(await page.isVisible('#no-paper') && await page.isHidden('#paper') && await page.textContent('#recipe') === 'Velvia 100 · Slide · 0 EV', `slide film: the paper tab says that none is used, ${await page.textContent('#recipe')}`);
await tab('film');
await after(() => page.click('#film [data-value=kodak_vision3_500t]'));
await tab('paper');
await shot('4-paper');
check(/2383.*suggested/.test(await page.textContent('#paper button:first-child')), 'the paper meant for the film is marked');
const papers = await page.$$eval('#paper button:not([hidden])', (b) => b.map((e) => e.dataset.value));
await tab('film');
await after(() => page.click('#film [data-value=kodak_portra_400]'));
await tab('paper');
const p2 = new Set();
for (const n of [...papers.slice(1), papers[0]]) p2.add((await after(() => page.click(`#paper [data-value=${n}]`))).hash);
check(papers.length === 8 && p2.size === 8 && p2.has(first.hash), '8 papers give 8 different pictures, and the default comes back unchanged');
}

if (part('controls')) {
// Nothing the controls do may move the photo.
const place = () => page.evaluate(() => { const b = document.getElementById('photo').getBoundingClientRect(); return JSON.stringify([b.x, b.y, b.width, b.height, window.app.view.matrix]); });
const home = await place(), moved = [];
for (const t of ['paper', 'ev', 'grain', 'halation', 'presets', 'film']) { await tab(t); await page.waitForTimeout(60); if (await place() !== home) moved.push(t); }
check(!moved.length, `the photo keeps its size and place on every tab ${moved}`);

await tab('ev');
const up = await after(() => slide(3)), top = await page.textContent('#value');
await shot('5-exposure');
const down = await after(() => slide(-4)), low = await page.textContent('#value');
check(top === '+1 EV' && low === '−1⅓ EV' && down.mean < first.mean && first.mean < up.mean, `exposure: ${low} mean ${down.mean.toFixed(0)}, 0 mean ${first.mean.toFixed(0)}, ${top} mean ${up.mean.toFixed(0)}`);
check(await page.isHidden('#match') && await page.textContent('#recipe') === 'Portra 400 · Portra Endura · −1⅓ EV', `the top follows the settings: ${await page.textContent('#recipe')}`);
check(await place() === home, 'the photo has not moved while developing');
check((await after(() => page.click('#reset'))).hash === first.hash, 'reset gives exactly the default picture again');
for (const [t, v] of [['grain', 200], ['halation', 500]]) {
  await tab(t);
  check((await after(() => slide(v))).hash !== first.hash && (await after(() => page.click('#reset'))).hash === first.hash, `${t} slider changes the picture and resets`);
}

// Presets: save, use, rename, replace, delete, and still there after a restart.
await tab('ev'); await slide(2); await tab('grain'); await slide(150); await settled();
const mine = await look();
await tab('presets');
await page.click('#presets button:first-child');
await shot('10-preset');
await page.fill('#name', 'Warm evening');
await page.click('#naming-form [value=save]');
const chips = () => page.$$eval('#presets button', (b) => b.map((e) => e.firstChild.textContent));
check((await chips()).join() === 'Save current look,Warm evening,Edit', `preset saved: ${await chips()}`);
await tab('ev'); await page.click('#reset'); await tab('grain'); await page.click('#reset'); await settled();
check((await look()).hash === first.hash, 'back to the default look');
await tab('presets');
check((await after(() => page.click('#presets button:nth-child(2)'))).hash === mine.hash, 'the preset brings back exactly the same picture');
await shot('11-presets');
await page.click('#presets button:first-child'); await page.click('#naming-form [value=save]');
await page.click('#presets button:last-child');
await page.fill('#rows .item:nth-child(1) input', 'Evening'); await page.press('#rows .item:nth-child(1) input', 'Enter');
await page.click('#rows .item:nth-child(2) button'); await page.click('#rows .item:nth-child(2) button');
await shot('12-edit-presets');
await page.click('#editing-close');
check((await chips()).join() === 'Save current look,Evening,Edit', `renamed one, deleted the other: ${await chips()}`);
await page.reload();
await page.waitForFunction(() => window.app?.presets.length === 1);
check(await page.evaluate(() => window.app.presets[0].name === 'Evening' && window.app.presets[0].look.grain === 1.5), 'presets survive a restart');
await page.setInputFiles('#file', dng);
await settled();
await tab('grain');
}

// Real touches: each finger is a point, as on the phone.
const cdp = await context.newCDPSession(page);
const touch = (type, ...p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p.map(([x, y], id) => ({ x, y, id })) });
const st = await page.locator('#stage').boundingBox(), cx = st.x + st.width / 2, cy = st.y + st.height / 2;
const view = () => page.evaluate(() => window.app.view);
/** Photo point under a point of the page. */
const under = async (x, y) => { const v = await view(), r = await page.evaluate(() => devicePixelRatio); return [v.x + ((x - st.x) * r - v.screen[0] / 2) / v.s, v.y + ((y - st.y) * r - v.screen[1] / 2) / v.s]; };
async function pinch(x, y, from, to, steps = 12) {
  await touch('touchStart', [x - from, y], [x + from, y]);
  for (let i = 1; i <= steps; i++) await touch('touchMove', [x - from - (to - from) * i / steps, y], [x + from + (to - from) * i / steps, y]);
  await touch('touchEnd');
}
async function drag(x, y, dx, dy, steps = 8) {
  await touch('touchStart', [x, y]);
  for (let i = 1; i <= steps; i++) await touch('touchMove', [x + dx * i / steps, y + dy * i / steps]);
  await touch('touchEnd');
}
async function doubleTap(x, y) { for (let i = 0; i < 2; i++) { await touch('touchStart', [x, y]); await touch('touchEnd'); await page.waitForTimeout(60); } await page.waitForTimeout(350); }

const page0 = await page.evaluate(() => [visualViewport.scale, innerWidth, document.getElementById('save').getBoundingClientRect().width].join());
if (part('zoom')) {
const fit = await view();
const [ow, oh] = await page.evaluate(() => { const i = window.app.info; return i.orientation > 4 ? [i.height, i.width] : [i.width, i.height]; });
let a = await under(cx + 40, cy - 60);
await pinch(cx + 40, cy - 60, 40, 90);
let b = await under(cx + 40, cy - 60), v = await view();
const level = await page.evaluate(() => [document.getElementById('level').textContent, document.getElementById('level').classList.contains('on')]);
check(v.s > fit.s * 1.8 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 12 / v.s, `pinch zooms about the fingers: ${(fit.s * 100).toFixed(0)}% to ${(v.s * 100).toFixed(0)}%, photo point moved ${(Math.hypot(a[0] - b[0], a[1] - b[1]) * v.s).toFixed(1)} screen pixels`);
check(level[1] && level[0] === `${Math.round(v.s * 100)}%`, `the zoom level shows: ${level[0]}`);
await page.waitForTimeout(1300);
check(!(await page.evaluate(() => document.getElementById('level').classList.contains('on'))), 'and goes away again');
await settled();
await shot('6a-zoomed');
for (let i = 0; i < 4; i++) await pinch(cx, cy, 20, 170);
v = await view();
check(v.s === 4, `it stops at ${v.s * 100}%`);
await settled();
await shot('6b-400');
// Dragging far past every edge must leave the screen full of photo.
let inside = true;
for (const [dx, dy] of [[300, 0], [0, 400], [-300, 0], [0, -400]]) {
  for (let i = 0; i < 45; i++) await drag(cx - dx / 2, cy - dy / 2, dx, dy, 2);
  v = await view();
  const half = [v.screen[0] / 2 / v.s, v.screen[1] / 2 / v.s];
  inside &&= v.x >= half[0] - .01 && v.x <= ow - half[0] + .01 && v.y >= half[1] - .01 && v.y <= oh - half[1] + .01;
}
check(inside && v.y > oh - v.screen[1] / 2 / v.s - 1, 'dragging stops at the edges of the photo');
for (let i = 0; i < 5; i++) await pinch(cx, cy, 170, 20);
check((await view()).fit && await page.evaluate(() => window.app.settled), 'pinching in stops at the whole photo');
check((await look()).hash === first.hash, 'and it is the same picture as before');

}

if (part('keep')) {
const a = await under(st.x + 90, st.y + 300);
await doubleTap(st.x + 90, st.y + 300);
const b = await under(st.x + 90, st.y + 300), v = await view();
check(v.s === 1 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 2 && await page.getAttribute('#zoom', 'aria-pressed') === 'true', `double-tap goes to 100% at the spot tapped (${Math.hypot(a[0] - b[0], a[1] - b[1]).toFixed(1)} pixels off)`);
await settled();
const sharp = await look(), here = JSON.stringify(await view());
const steady = [];
const still = async (n) => { if (JSON.stringify(await view()) !== here) steady.push(n); };
// The quick preview comes first, the real grain follows.
await tab('film');
await page.click('#film [data-value=kodak_gold_200]');
await page.waitForFunction(() => document.getElementById('note').hidden && window.app.look.film === 'kodak_gold_200' && !window.app.settled, null, { polling: 10 });
await still('film'); await settled(); await still('film');
const gold = await look();
await tab('paper'); await page.click('#paper [data-value=kodak_2383]'); await settled(); await still('paper');
await tab('ev'); await slide(3); await settled(); await still('exposure');
await tab('grain'); await slide(0); await settled(); await still('grain');
await page.click('#reset'); await tab('ev'); await page.click('#reset');
const hb = await page.locator('#compare').boundingBox();
await page.mouse.move(hb.x + 9, hb.y + 9); await page.mouse.down();
const plain = await look(); await shot('6c-before'); await still('compare');
await page.mouse.up();
await tab('paper'); await page.click('#paper [data-value=kodak_portra_endura]'); await tab('film'); await page.click('#film [data-value=kodak_portra_400]'); await settled();
check(!steady.length, `zoom and position stay put for film, paper, sliders and compare ${steady}`);
check((await look()).hash === sharp.hash && gold.hash !== sharp.hash && plain.hash !== sharp.hash, 'the sharp picture comes back exactly');
await doubleTap(cx, cy);
check((await view()).fit, 'double-tap again shows the whole photo');
await page.click('#zoom'); await page.waitForTimeout(300);
check((await view()).s === 1, 'the Actual pixels button goes to 100%');
await page.click('#zoom'); await page.waitForTimeout(300);

}

if (part('zoom')) {
// A pinch on the buttons must do nothing at all.
const foot = await page.locator('footer').boundingBox();
for (const y of [foot.y + 25, foot.y - 60]) await pinch(cx, y, 30, 150);
await pinch(cx, st.y - 15, 30, 150);
check(await page.evaluate(() => [visualViewport.scale, innerWidth, document.getElementById('save').getBoundingClientRect().width].join()) === page0, 'the page and its buttons never zoom');
await settled();
check((await look()).hash === first.hash, 'the photo ends where it began');
const m = await page.evaluate(() => window.app.memory);
console.log(`     memory while zoomed: GPU ${(m.gpu / 1e6).toFixed(0)}, WebAssembly ${(m.wasm / 1e6).toFixed(0)}, JavaScript ${(m.js / 1e6).toFixed(0)} MB`);
}

if (part('bw') || part('bw2') || part('bw3')) {
/** Pixels on screen whose three colours differ. The photo covers part of the stage; the rest is grey anyway. */
const tinted = () => page.evaluate(async () => {
  await new Promise((k) => { requestAnimationFrame(() => requestAnimationFrame(k)); });
  const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) n += d[i] !== d[i + 1] || d[i] !== d[i + 2];
  return n;
});
const text = (s) => page.textContent(s), hint = () => page.$eval('#hint > :not(.off)', (e) => e.textContent), film = (f) => page.click(`#film [data-value=${f}]`);
const shownPapers = () => page.$$eval('#paper button:not([hidden])', (b) => b.map((e) => e.dataset.value).join());
if (part('bw')) {
check(await text('#bw-title') === 'Black and white (not part of spektrafilm)' && await page.$eval('#bw-title', (t) => { const b = []; for (let e = t.nextElementSibling; e; e = e.nextElementSibling) b.push(e.dataset.value); return b.join(); }) === 'kodak_trix400_d76_8min,ilford_hp5_plus,kodak_t_max_100,kodak_double_x_5222,agfa_apx_400,fujifilm_neopan_100_acros_ii', 'black and white has its own group, last in the row');
await tab('paper');
check(!(await shownPapers()).includes('mgrc') && (await shownPapers()).split(',').length === 8, 'colour film does not offer the black and white paper');
await after(() => page.click('#paper [data-value=kodak_2383]'));
await tab('film');
const trix = await after(() => film('kodak_trix400_d76_8min'));
await shot('15-bw-film');
check(await text('#recipe') === 'Tri-X 400 · Multigrade RC Deluxe · 0 EV' && await page.isHidden('#match'), `chosen: ${await text('#recipe')}, without “Matches spektrafilm”`);
check(await tinted() === 0, 'every pixel on screen is neutral grey');
await tab('paper'); await shot('16-bw-paper');
check(await shownPapers() === 'ilford_mgrc_deluxe_grade2' && await page.isVisible('#paper [data-value=ilford_mgrc_deluxe_grade2]'), 'black and white film only offers Multigrade');
await tab('ev');
const up = await after(() => slide(3)), down = await after(() => slide(-3));
check(down.mean < trix.mean && trix.mean < up.mean && (await after(() => page.click('#reset'))).hash === trix.hash, `exposure: ${down.mean.toFixed(0)}, ${trix.mean.toFixed(0)}, ${up.mean.toFixed(0)}, and reset comes back`);
for (const [t, v] of [['grain', 200], ['grain', 0], ['halation', 500], ['halation', 0]]) {
  await tab(t);
  const h = await hint();
  check((await after(() => slide(v))).hash !== trix.hash && await tinted() === 0 && (await after(() => page.click('#reset'))).hash === trix.hash, `${t} ${v}% changes the picture, stays grey, resets. Hint: ${h}`);
  check(!/matches spektrafilm|Red glow/.test(h), 'the hint is right for black and white');
}
}
if (part('bw3')) {
const seen = new Set([(await look()).hash]);
for (const [f, name, label, rms] of [['kodak_t_max_100', 'T-Max 100', 'Kodak black and white · curve estimated', 'Kodak’s published RMS 8'],
  ['kodak_double_x_5222', 'Double-X 5222', 'Kodak black and white cinema', 'Kodak’s published RMS 14'], ['agfa_apx_400', 'APX 400', 'Agfa black and white · developer assumed', 'Agfa’s published RMS 14'],
  ['fujifilm_neopan_100_acros_ii', 'Neopan 100 Acros II', 'Fujifilm black and white · sharpness estimated', 'Fujifilm’s published RMS 7']]) {
  await tab('film');
  const plain = await after(() => film(f));
  await shot(`20-${f}`);
  check(await text('#recipe') === `${name} · Multigrade RC Deluxe · 0 EV` && await text(`#film [data-value=${f}] small`) === label && await page.isHidden('#match'), `${name}: ${await text('#recipe')}, labelled “${label}”`);
  check(!seen.has(plain.hash) && await tinted() === 0, 'a picture of its own, every pixel on screen neutral grey');
  seen.add(plain.hash);
  await tab('paper'); check(await shownPapers() === 'ilford_mgrc_deluxe_grade2', 'only on Multigrade');
  await tab('grain'); check((await hint()).startsWith(`100% is ${rms}.`), await hint());
  check((await after(() => slide(0))).hash !== plain.hash && await tinted() === 0 && (await after(() => page.click('#reset'))).hash === plain.hash, 'grain off changes the picture, stays grey, resets');
  await page.click('#zoom'); await page.waitForTimeout(400); await settled();
  check(await tinted() === 0 && (await view()).s === 1, 'actual pixels: neutral grey');
  if (f === 'kodak_t_max_100') await shot('21-tmax-actual-pixels');
  await page.click('#zoom'); await page.waitForTimeout(400); await settled();
}
await page.click('#about'); await page.locator('#bw-accuracy').scrollIntoViewIfNeeded(); await shot('22-credits-new');
check(/T-Max 100, Kodak Double-X 5222 and Agfa APX 400 start from.*FLX Film Lab.*F-4016 and H-1-5222 and Agfa’s of 1995/s.test((await text('#bw-credits')).replace(/\s+/g, ' ')) && /T-Max 100 is an estimate.*Refinal, 6 minutes, is assumed.*Neopan 100 Acros II is an estimate taken from T-Max 100, because Fujifilm publishes no chart/s.test((await text('#bw-accuracy')).replace(/\s+/g, ' ')) && /AF3-0258E/.test(await text('#bw-credits')), 'About credits their sources and names what is estimated');
await page.click('#info-close');
await tab('film'); await after(() => film('kodak_portra_400'));
}
if (part('bw2')) {
await tab('paper'); await after(() => page.click('#paper [data-value=kodak_2383]'));
const portra = await look();
await tab('film'); const hp5 = await after(() => film('ilford_hp5_plus'));
await tab('grain'); await shot('17-hp5-grain');
check(hp5.hash !== portra.hash && await tinted() === 0 && await hint() === 'Grain and sharpness are estimates. Ilford doesn’t publish them.', `HP5: ${await hint()}`);
await page.click('#zoom'); await page.waitForTimeout(400); await settled();
const sharp = await look();
await shot('18-hp5-actual-pixels');
check(await tinted() === 0 && (await view()).s === 1, 'actual pixels: neutral grey, grain included');
const cb = await page.locator('#compare').boundingBox();
await page.mouse.move(cb.x + 9, cb.y + 9); await page.mouse.down();
const colour = await look(), was = await tinted();
await page.mouse.up();
check(colour.hash !== sharp.hash && was > 0 && (await look()).hash === sharp.hash, 'hold to compare shows the photo in colour, and comes back');
await page.click('#zoom'); await page.waitForTimeout(400); await settled();
await slide(150); await tab('ev'); await slide(1); await settled();
const mine = await look();
await tab('presets'); await page.click('#presets button:first-child');
check(await page.getAttribute('#name', 'placeholder') === 'HP5 Plus on Multigrade RC Deluxe', 'preset: named after film and paper');
await page.fill('#name', 'Street'); await page.click('#naming-form [value=save]');
await tab('film'); await after(() => film('kodak_portra_400'));
check(await text('#recipe') === 'Portra 400 · 2383 · +⅓ EV', `back to colour, the paper from before returns: ${await text('#recipe')}`);
await tab('presets');
check((await after(() => page.click('#presets button:nth-child(2)'))).hash === mine.hash && await text('#recipe') === 'HP5 Plus · Multigrade RC Deluxe · +⅓ EV', 'the preset brings back exactly the same picture');
await page.reload();
await page.waitForFunction(() => window.app?.presets.length === 1);
check(await page.evaluate(() => window.app.presets[0].look.paper === 'ilford_mgrc_deluxe_grade2'), 'and survives a restart');
await page.setInputFiles('#file', dng); await settled();
await tab('film'); await after(() => film('ilford_hp5_plus')); await tab('film'); await after(() => film('fujifilm_velvia_100'));
check(await text('#recipe') === 'Velvia 100 · Slide · 0 EV' && await page.evaluate(() => window.app.look.paper) === 'kodak_portra_endura', 'then a slide film');
await page.click('#about'); await page.locator('#bw-accuracy').scrollIntoViewIfNeeded(); await shot('19-credits');
check(/Negs.*Fotufilm by MUAStudio Inc\..*FLX Film Lab/s.test((await text('#bw-credits')).replace(/\s+/g, ' ')) && /not a real roll.*interpretation.*grain and sharpness are estimates/s.test(await text('#bw-accuracy')), 'About credits the sources and says what accurate means');
await page.click('#info-close');
}
}

if (part('files')) {
await page.click('#zoom');
await page.waitForTimeout(300);
await drag(cx, cy, -90, 70);
await settled();
await shot('6-actual-pixels');
const crop = await page.evaluate(() => {
  const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  return { matrix: window.app.view.matrix, w: c.width, h: c.height, data: Array.from(d.filter((_, i) => i % 4 < 3)) };
});
fs.writeFileSync(path.join(out, 'crop.json'), JSON.stringify(crop));
await page.click('#zoom');
await page.waitForTimeout(300);
await settled();
check((await look()).hash === first.hash, 'leaving actual pixels returns to the same picture');
const text = await page.evaluate(() => { const i = window.app.info; return i.orientation > 4 ? `${i.height} × ${i.width}` : `${i.width} × ${i.height}`; });

async function save(format) {
  await page.click('#save');
  if (format === 'jpeg') { await shot('7-save'); check((await page.textContent('#sheet-text')).includes(`${text} pixels`), `the save screen says ${text}`); }
  await page.click(`#${format}`);
  await page.click('#fast');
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
await page.click('#save'); await page.click('#jpeg'); await page.click('#fast');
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
const offlineBW = await after(() => page.click('#film [data-value=ilford_hp5_plus]'));
check(![c200.hash, first.hash].includes(offlineBW.hash) && await page.textContent('#recipe') === 'HP5 Plus · Multigrade RC Deluxe · 0 EV', 'offline: black and white works too');
for (const f of ['kodak_t_max_100', 'kodak_double_x_5222', 'agfa_apx_400', 'fujifilm_neopan_100_acros_ii']) {
  const got = await after(() => page.click(`#film [data-value=${f}]`));
  check(![c200.hash, first.hash, offlineBW.hash].includes(got.hash), `offline: ${await page.textContent('#recipe')} works too`);
}
await page.goto(`${url}web/test.html`);
await page.waitForFunction(() => window.ready);
check(true, 'offline: the speed test page opens');
}

check(!missing.length, `nothing is missing ${missing}`);
check(!outside.length, `no request left the device ${outside}`);
check(!errors.length, `no script errors ${errors}`);
await browser.close();
process.exit(bad ? 1 : 0);
