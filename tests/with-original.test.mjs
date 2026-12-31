// "Save with Original" in the app, used like a person would.
//   node with-original.test.mjs match OUT photo.dng [i/n] [from]   each control, saved both ways, for tests/match.py
//   node with-original.test.mjs flow  OUT photo.dng         first use, cancel, restore, cut off, offline
//   node with-original.test.mjs large OUT photo48.dng       over 12 MP; `full` at the end: do not cancel (minutes)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU, IPHONE, serve, watch } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [part, out, dng, share = '0/1', from = 0] = process.argv.slice(2), [turn, of] = share.split('/').map(Number);
fs.mkdirSync(out, { recursive: true });
const { server, url } = serve(), browser = await chromium.launch(GPU), context = await browser.newContext({ ...IPHONE, acceptDownloads: true }), outside = watch(context);
await context.addInitScript(() => {
  navigator.canShare = () => false; // the download link is easier to catch here
  window.locks = 0;
  Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => { window.locks++; const l = { released: false, release: async () => { if (!l.released) window.locks--; l.released = true; } }; return l; } } });
});
const page = await context.newPage(), errors = [], asked = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('request', (r) => { if (r.url().includes('/web/original/')) asked.push(r.url()); });
let bad = 0;
const check = (ok, text) => { bad += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
const settled = () => page.waitForFunction(() => window.app?.settled && document.getElementById('note').hidden, null, { timeout: 90000 }).catch(async (e) => { throw new Error(`${e.message.split('\n')[0]}; the note says: ${await page.textContent('#note-text')}`); });
const text = (s) => page.textContent(s), notes = () => page.$$eval('#sheet-notes li', (l) => l.map((e) => e.textContent).join('\n'));
const hash = () => page.evaluate(async () => {
  await new Promise((k) => { requestAnimationFrame(() => requestAnimationFrame(k)); });
  const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let h = 0;
  for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i] + 256 * d[i + 1] + 65536 * d[i + 2]) | 0;
  return h;
});
const engines = () => page.workers().map((w) => w.url().split('/').at(-1)).sort().join();
const open = async () => { await page.setInputFiles('#file', dng); await page.waitForFunction(() => window.app?.info, null, { timeout: 90000 }); await settled(); };
const STEPS = { ev: 3, grain: 100, halation: 100 };
async function setLook(l) {
  await page.click('#tabs [data-tab=film]'); await page.click(`#film [data-value=${l.film ?? 'kodak_portra_400'}]`);
  if (!await page.evaluate(() => /Slide|Multigrade/.test(document.getElementById('recipe').textContent))) { await page.click('#tabs [data-tab=paper]'); await page.click(`#paper [data-value=${l.paper ?? 'kodak_portra_endura'}]`); }
  for (const [k, by] of Object.entries(STEPS)) {
    await page.click(`#tabs [data-tab=${k}]`);
    await page.evaluate((v) => { const r = document.getElementById('range'); r.value = v; r.dispatchEvent(new Event('input')); }, Math.round((l[k] ?? (k === 'ev' ? 0 : 1)) * by));
  }
  await page.click('#tabs [data-tab=camera]');
  const press = async (n, on) => { const b = page.locator(`#effects [data-effect=${n}]`); for (let i = 0; i < 2 && (await b.getAttribute('aria-pressed') === 'true') !== on; i++) await b.click(); };
  for (const n of ['pinhole', 'pinhole-soft', 'toy']) if (l.lens === n) await press(n, true);
  if (!l.lens) for (const n of ['pinhole', 'pinhole-soft', 'toy']) await press(n, false);
  await press('square', !!l.square);
  await press('leak', !!l.leak);
  for (const n of ['toy', 'leak']) if (l[n]) {
    if (!await page.isVisible('#strength') || await page.getAttribute('#strength', 'aria-label') !== (n === 'toy' ? 'Toy lens strength' : 'Light leak strength')) await page.click(`#effects [data-effect=${n}]`);
    await page.evaluate((v) => { const r = document.getElementById('strength'); r.value = v; r.dispatchEvent(new Event('input')); }, l[n] * 100);
  }
  if (l.leak) await shuffle(l.seed ?? 1);
  const is = await page.evaluate(() => window.app.look);
  if ((l.lens ?? 'none') !== is.lens || (l.leak ?? 0) !== is.leak || (l.leak && (l.seed ?? 1) !== is.seed) || !!l.square !== is.square || (l.toy && l.toy !== is.toy)) throw new Error(`the camera is set wrong: ${JSON.stringify(is)}`);
  await settled();
}
/** The Shuffle button, with chance giving this number. */
const shuffle = (seed) => page.evaluate((s) => { const r = Math.random; Math.random = () => (s - 0.5) / 999999; document.getElementById('shuffle').click(); Math.random = r; if (window.app.look.seed !== s) throw new Error(`leak ${window.app.look.seed} instead of ${s}`); }, seed);
const plan = async (format) => { await page.click('#save'); await page.click(`#${format}`); await page.click('#original'); await page.waitForSelector('#begin:not([disabled])'); };
const take = async (name) => {
  await page.waitForFunction(() => /^(Ready|Original could not)/.test(document.getElementById('sheet-title').textContent), null, { timeout: 900000 });
  if (!/^Ready/.test(await text('#sheet-title'))) throw new Error(await text('#sheet-text'));
  const said = await text('#sheet-text'), [d] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  await d.saveAs(path.join(out, name));
  await page.click('#close');
  return { said, name: d.suggestedFilename() };
};
const size = () => page.evaluate(() => { const i = window.app.info; return i.orientation > 4 ? `${i.height} × ${i.width}` : `${i.width} × ${i.height}`; });

await page.goto(`${url}web/`);
await open();

if (part === 'match') {
  const LOOKS = [{}, { ev: 1 }, { ev: -2 }, { halation: 0 }, { halation: 3 }, { grain: 0 }, { grain: 2 }, { grain: 0.5, ev: 1 / 3 },
    { film: 'kodak_vision3_250d', paper: 'kodak_2383', ev: -2 / 3, grain: 1.5, halation: 2 }, { film: 'kodak_gold_200', paper: 'fujifilm_crystal_archive_typeii', ev: 2 / 3 },
    { film: 'fujifilm_velvia_100', ev: -1 }, { film: 'kodak_kodachrome_64', grain: 1.5, halation: 3 },
    { film: 'kodak_trix400_d76_8min' }, { film: 'ilford_hp5_plus', ev: 1 / 3, grain: 1.5, halation: 3 },
    { film: 'kodak_t_max_100' }, { film: 'kodak_double_x_5222', ev: 1 / 3, halation: 3 }, { film: 'agfa_apx_400', grain: 1.5 }, { film: 'fujifilm_neopan_100_acros_ii', ev: -1 / 3 },
    { lens: 'pinhole' }, { lens: 'pinhole-soft', film: 'fujifilm_velvia_100', ev: 1 }, { lens: 'toy', toy: 0.5 }, { lens: 'toy', toy: 1, film: 'kodak_gold_200', ev: -1 / 3 }, { leak: 0.5, ev: 2 / 3 }, { leak: 1, film: 'fujifilm_velvia_100' }, { square: true },
    { lens: 'pinhole', leak: 0.5, square: true, film: 'ilford_hp5_plus' }, { lens: 'toy', toy: 0.8, leak: 0.6, square: true, film: 'kodak_t_max_100', ev: 1 / 3 },
    { leak: 0.5, seed: 236068 }, { leak: 0.5, seed: 854102, square: true, film: 'fujifilm_velvia_100', ev: 1 / 3 }];
  // The photo on screen, for tests/match.py: is it the leak that is saved?
  const screen = async (name) => fs.writeFileSync(path.join(out, name), JSON.stringify(await page.evaluate(() => { const c = document.getElementById('photo'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; return { matrix: window.app.view.matrix, w: c.width, h: c.height, data: Array.from(d.filter((_, i) => i % 4 < 3)) }; })));
  for (const [i, l] of LOOKS.entries()) {
    if (i % of !== turn || i < from) continue;
    await setLook(l);
    if (l.leak) {
      const seed = await page.evaluate(() => window.app.look.seed);
      await shuffle(seed + 1); await settled(); await screen(`${i}-other.screen`); // another leak: the comparison must notice
      await shuffle(seed); await settled(); await screen(`${i}-preview.screen`);
    }
    await page.click('#save'); await page.click('#tiff'); await page.click('#fast');
    await take(`${i}-fast.tif`);
    await plan('tiff');
    const n = await notes();
    check(/no exact equivalent/.test(n) === !!(l.grain && l.grain !== 1), `look ${i}: ${n.split('\n').at(-1)}`);
    check(/Black and white is not part of spektrafilm/.test(n) === /trix|hp5|t_max|double_x|apx|acros/.test(l.film), 'says so for black and white, and only then');
    check(/Camera effects are not part of spektrafilm/.test(n) === !!(l.lens || l.leak), 'says so for camera effects, and only then');
    check(!/_|=|random in every/.test(n) && /grain is the same every time/.test(n) === (l.grain !== 0) && /glare is random/.test(n) === !/velvia|kodachrome/.test(l.film), 'plain words, and the right remarks about grain and glare');
    await page.click('#begin');
    await take(`${i}-original.tif`);
    if (i === 10) { // slide film has no glare: nothing random is left
      await settled();
      await plan('tiff'); await page.click('#begin'); await take('again.tif');
      check(fs.readFileSync(path.join(out, 'again.tif')).equals(fs.readFileSync(path.join(out, '10-original.tif'))), 'Original’s grain repeats: saving again gives the same file');
    }
    fs.writeFileSync(path.join(out, `${i}.json`), JSON.stringify(l));
    await settled();
  }
}

if (part === 'flow') {
  check(!asked.length, `nothing of Original is loaded before it is chosen ${asked}`);
  await setLook({ film: 'kodak_portra_160', ev: 1 / 3, grain: 1.5 });
  await page.click('#zoom'); await page.waitForTimeout(400);
  await page.evaluate(() => { const s = document.getElementById('stage'), b = s.getBoundingClientRect(); const f = (t, x) => s.dispatchEvent(new PointerEvent(t, { pointerId: 1, clientX: b.x + x, clientY: b.y + 200, bubbles: true })); s.setPointerCapture = () => {}; f('pointerdown', 200); f('pointermove', 150); f('pointermove', 90); f('pointerup', 90); });
  await settled();
  const state = () => page.evaluate(() => JSON.stringify([window.app.look, window.app.view]));
  const was = [await state(), await hash()];
  await page.click('#save');
  await shot('1-save');
  check(/seconds/.test(await text('#original-time')), `offers: ${await text('#fast')} / ${await text('#original')}`);
  await page.click('#close');
  await plan('jpeg');
  await shot('2-plan');
  const n = await notes();
  check(/downloaded: 47 MB/.test(n) && /no exact equivalent/.test(n) && /Stay on this page/.test(n) && /Your settings: Exposure \+⅓, Grain 150%\./.test(n) && !/_/.test(n) && !/12 MP/.test(n), `says before it starts:\n${n}`);
  check(!asked.length, 'reading the notes loads nothing');

  await page.click('#begin');
  await page.waitForFunction(() => /^Grain/.test(document.getElementById('sheet-text').textContent), null, { timeout: 120000 });
  check(engines() === 'original-worker.js', `while it runs, only Original is in memory: ${engines()}`);
  check(await page.evaluate(() => window.locks) === 1, 'the screen is kept on');
  await page.click('#close');
  await page.waitForSelector('#sheet:not([open])', { state: 'hidden' });
  await settled();
  check(engines() === 'app-worker.js' && await page.evaluate(() => window.locks) === 0, `cancel stops Original and brings the engine back: ${engines()}`);
  check(await state() === was[0] && await hash() === was[1], 'after cancel: same photo, settings, zoom and place, same pixels on screen');

  asked.length = 0;
  await plan('jpeg');
  check(!/downloaded/.test(await notes()), 'the second time nothing is downloaded');
  await page.evaluate(() => {
    window.seen = [];
    window.poll = setInterval(() => window.seen.push([performance.now(), document.getElementById('sheet-bar').value, document.getElementById('sheet-text').textContent]), 250);
  });
  await page.click('#begin');
  await page.waitForFunction(() => /^Scanning/.test(document.getElementById('sheet-text').textContent), null, { timeout: 200000 });
  await shot('3-running');
  await page.waitForFunction(() => /^Ready/.test(document.getElementById('sheet-title').textContent), null, { timeout: 200000 });
  const seen = await page.evaluate(() => { clearInterval(window.poll); return window.seen; });
  const back = seen.filter((s, i) => i && s[1] < seen[i - 1][1]).length, end = seen.at(-1)[0], secs = (t) => { const m = t.match(/(\d+) min(?: (\d+) s)?/), s = t.match(/bout (\d+) seconds/); return m ? m[1] * 60 + Number(m[2] ?? 0) : s ? Number(s[1]) : null; };
  const half = seen[Math.floor(seen.length / 2)];
  check(!back && seen.at(-2)[1] > 0.9, `progress only goes forward, to ${(seen.at(-2)[1] * 100).toFixed(0)}%`);
  check(Math.abs(secs(half[2]) - (end - half[0]) / 1000) < 20, `time left, half way: said “${half[2].split('.')[0]}”, was ${((end - half[0]) / 1000).toFixed(0)} s`);
  await shot('4-ready');
  const got = await take('saved.jpeg');
  check(got.said.startsWith(`${await size()} pixels`) && !/Warning/.test(got.said) && / Original /.test(got.name), `saved ${got.name}: ${got.said}`);
  await settled();
  check(await state() === was[0] && await hash() === was[1], 'after saving: same photo, settings, zoom and place, same pixels on screen');

  // The page dies in the middle.
  await plan('jpeg');
  check(/about \d|min/.test(await text('#sheet-text')), `the estimate now comes from this device: ${await text('#sheet-text')}`);
  await page.click('#begin');
  await page.waitForFunction(() => /^Grain/.test(document.getElementById('sheet-text').textContent), null, { timeout: 120000 });
  await page.waitForFunction(() => document.body.dataset.offline === 'yes');
  await page.reload();
  await page.waitForSelector('#note.bad:not([hidden])');
  await shot('5-cut-off');
  check(/Portra 160.*3(\.0)? MP.*Grain.*Safari probably ran out of memory/.test(await text('#note-text')), `on return: ${await text('#note-text')}`);
  await open();
  check(await state() === was[0] && await hash() === was[1], 'opening the photo again brings settings and zoom back');

  { // A browser that refuses storage, asks for a Private tab warning and has no wake lock.
    const other = await browser.newContext(IPHONE), p = await other.newPage();
    await other.addInitScript(() => {
      caches.open = () => Promise.reject(new DOMException('no', 'SecurityError'));
      navigator.storage.getDirectory = () => Promise.reject(new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError'));
      Object.defineProperty(navigator, 'wakeLock', { value: undefined });
    });
    await p.goto(`${url}web/`); await p.setInputFiles('#file', dng);
    await p.waitForFunction(() => window.app?.settled, null, { timeout: 90000 });
    await p.click('#save'); await p.click('#original'); await p.waitForSelector('#begin:not([disabled])');
    check(/Private tab, so they are deleted/.test(await p.textContent('#sheet-notes')), 'Private tab: says that the files are not kept');
    await p.click('#begin');
    await p.waitForFunction(() => /^Grain/.test(document.getElementById('sheet-text').textContent), null, { timeout: 120000 });
    check(/touch the screen now and then/.test(await p.textContent('#sheet-text')), `without storage or wake lock it still runs: ${await p.textContent('#sheet-text')}`);
    await other.close();
  }

  { // Original's files cannot be loaded at all: say so, and lose nothing.
    const other = await browser.newContext(IPHONE), p = await other.newPage();
    await other.addInitScript(() => { caches.open = () => Promise.reject(new DOMException('no', 'SecurityError')); });
    await p.goto(`${url}web/`); await p.setInputFiles('#file', dng);
    await p.waitForFunction(() => window.app?.settled, null, { timeout: 90000 });
    await other.route('**/original/**', (r) => r.abort());
    await p.click('#save'); await p.click('#original'); await p.waitForSelector('#begin:not([disabled])'); await p.click('#begin');
    await p.waitForFunction(() => /could not finish/.test(document.getElementById('sheet-title').textContent), null, { timeout: 15000 });
    check(/settings are unchanged/.test(await p.textContent('#sheet-text')), `files missing: ${await p.textContent('#sheet-text')}`);
    await p.click('#close');
    await p.waitForFunction(() => window.app.settled, null, { timeout: 90000 });
    await other.close();
  }

  // Without any network, on slide film.
  server.closeAllConnections(); server.close();
  await context.setOffline(true);
  await page.goto(`${url}web/`);
  await open();
  await setLook({ film: 'fujifilm_velvia_100' });
  await plan('jpeg');
  check(!/downloaded/.test(await notes()) && /Velvia 100 slide/.test(await text('#sheet-text')), `offline: ${await text('#sheet-text')}`);
  await page.click('#begin');
  check(/Developed by the Python program/.test((await take('offline.jpeg')).said), 'offline: Original works, with slide film');
  await page.goto(`${url}web/original/`);
  check(await page.title() !== '' && await page.locator('#film').count() === 1, 'offline: the separate page opens');
}

if (part === 'large') {
  await page.click('#save');
  await page.click('#close'); await page.click('#tabs [data-tab=camera]'); await page.click('#effects [data-effect=square]'); await settled(); await page.click('#save');
  check(/at 9\.?\d* MP/.test(await text('#original-time')), `square: ${await text('#original-time')}`);
  await page.click('#close'); await page.click('#effects [data-effect=square]'); await settled(); await page.click('#save');
  check(/at 12 MP/.test(await text('#original-time')), await text('#original-time'));
  await shot('6-large-save');
  await page.click('#jpeg'); await page.click('#original'); await page.waitForSelector('#begin:not([disabled])');
  check(/has 48\.?\d* MP.*limited to 12 MP/.test(await notes()) && await text('#begin') === 'Start at 12 MP', `${await text('#begin')}: ${(await notes()).split('\n')[1]}`);
  await shot('6-large');
  const was = await hash();
  await page.click('#begin');
  if (process.argv[5] !== 'full') { // stop as soon as Python has the photo
    await page.waitForFunction(() => /^Exposing/.test(document.getElementById('sheet-text').textContent), null, { timeout: 200000 });
    await page.click('#close');
    await settled();
    check(await hash() === was, 'cancelled: the same picture is back');
  } else {
  const got = await take('large.jpeg');
  check(/^(4032 × 3024|3024 × 4032) pixels/.test(got.said) && !/Warning/.test(got.said), got.said);
  await settled();
  check(await hash() === was, 'the same picture is back');
  }
}

check(!outside.length, `no request left the device ${outside}`);
check(!errors.length, `no script errors ${errors}`);
await browser.close();
server.closeAllConnections(); server.close();
process.exit(bad ? 1 : 0);
