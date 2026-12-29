// Original mode in a phone-sized browser.
//   node original.test.mjs PHOTO.dng OUT_DIR
// Checks the page, its settings, slide film, saving, errors, offline use, and
// that nothing leaves the device. The pictures are checked by original.py.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { IPHONE, serve, watch } from './serve.mjs';
const [photo, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const { server, url, missing } = serve();
const browser = await chromium.launch(), context = await browser.newContext({ ...IPHONE, acceptDownloads: true }), outside = watch(context);
const page = await context.newPage(), errors = [];
page.on('pageerror', (e) => errors.push(e.message));
let failed = 0;
const ok = (what, pass, note = '') => { if (!pass) failed++; console.log(pass ? 'ok  ' : 'FAIL', what, note); };
const status = (re, t = 200000) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('#status').textContent), re, { timeout: t });
const text = (s) => page.textContent(s);
const open = async () => { await page.goto(`${url}web/original/`); await status('^Ready|Stopped'); if (await text('#error')) throw new Error(await page.evaluate(() => window.lastReport())); await page.waitForSelector('#settings label', { state: 'attached' }); };
const field = (group, name) => page.locator(`details[data-group="${group}"] label`, { has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).locator('input, select');
const save = async (name) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('#save')]); await d.saveAs(`${out}/${name}`); return d.suggestedFilename(); };
const develop = async (button) => { await page.click(button); await status('Finished|Stopped'); return page.evaluate(() => window.lastReport()); };

await open();
ok('starts', await text('#status') === 'Ready', await text('#error'));
ok('noindex', await page.locator('meta[name=robots][content=noindex]').count() === 1);
ok('20 films, 8 papers', await page.locator('#film option').count() === 20 && await page.locator('#paper option').count() === 8);
ok('settings shown', await page.locator('#settings label').count() > 90, `${await page.locator('#settings label').count()} settings`);
ok('no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
ok('cannot start without a photo', await page.isDisabled('#go'));
ok('replacements are listed', await page.locator('#replaced dt').count() === 5);

await page.locator('details[data-group="print_render"] summary').click();
await field('print_render', 'glare: active').uncheck(); // the only part that never repeats
await page.setInputFiles('#file', photo);
let r = await develop('#go');
ok('develops a DNG', /Total/.test(r), r.split('\n').slice(0, 14).join(' | '));
ok('saves a JPEG', (await save('print.jpg')).endsWith('.jpg'));
await page.screenshot({ path: `${out}/page.png`, fullPage: true });

await page.selectOption('#film', 'fujifilm_velvia_100');
await page.waitForFunction(() => /scanned/.test(document.querySelector('#hint').textContent));
ok('slide film is scanned by default', await field('io', 'scan film').isChecked());
ok('a new film brings its own settings', await field('print_render', 'glare: active').isChecked());
await page.selectOption('#format', 'tiff');
await page.locator('details[data-group="film_render.grain"] summary').click();
const area = field('film_render.grain', 'particle area um2');
await area.fill('nonsense'); await area.blur();
ok('a wrong entry is put back', await area.inputValue() === '0.2');
await area.fill('0,4'); await area.blur();
r = await develop('#go');
ok('slide film', /Total/.test(r) && r.includes('{"film_render.grain.particle_area_um2":0.4}'), r.split('\n').find((l) => l.startsWith('Settings')));
await save('slide.tif');

await page.setInputFiles('#file', { name: 'broken.dng', mimeType: 'application/octet-stream', buffer: Buffer.from('not a photo') });
await develop('#go');
ok('a broken file gives an error', (await text('#error')).length > 5, await text('#error'));
await page.setInputFiles('#file', photo);
await page.click('#go'); await status('Reading|Setting|Exposing'); await page.click('#stop'); await status('^Ready');
ok('Stop, then ready again', await page.isEnabled('#go'));

await page.waitForFunction(() => /Works offline|Not stored/.test(document.querySelector('#offline').textContent), null, { timeout: 60000 });
ok('stored for offline use', /Works offline/.test(await text('#offline')));
server.close(); server.closeAllConnections();
await open();
await page.setInputFiles('#file', photo);
r = await develop('#go');
ok('works with the server gone', /Total/.test(r), await text('#error'));
ok('nothing left the device', outside.length === 0, outside.join(' '));
ok('no missing files, no page errors', !missing.length && !errors.length, [...missing, ...errors].join(' '));
await browser.close();
process.exit(failed ? 1 : 0);
