// With every camera effect off, does the app still save what another version saved, byte for byte?
//   node unchanged-app.mjs OLD_CHECKOUT photo.dng fast             every film: the saved TIFF and the preview
//   node unchanged-app.mjs OLD_CHECKOUT small.dng original [i/n]   every film with Save with Original
// Runs each version's own app code on this photo. Glare is random in spektrafilm itself, so it is off.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { GPU } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const [old, dng, way, share = '0/1'] = process.argv.slice(2), [turn, of] = share.split('/').map(Number);
const roots = [path.resolve(old, 'web'), path.resolve(import.meta.dirname, '../web')];
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
async function run(root) {
  const server = http.createServer((q, r) => {
    const f = q.url === '/photo' ? dng : path.join(root, decodeURIComponent(q.url.split('?')[0]));
    if (!fs.existsSync(f)) { r.statusCode = 404; r.end(); return; }
    r.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'text/plain');
    fs.createReadStream(f).pipe(r);
  }).listen(0);
  const browser = await chromium.launch(GPU), page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/NOTICE.txt`);
  const out = await page.evaluate(async ([way, turn, of]) => {
    const { catalogue } = await import('/tables.js'), all = await catalogue(), file = new File([await (await fetch('/photo')).arrayBuffer()], 'photo.dng');
    const camera = await import('/camera.js').catch(() => null); // the other version may have none
    const hash = async (a) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', a))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    const plain = (f) => { const l = { film: f, paper: all.films[f].paper ?? 'kodak_portra_endura', ev: 0, grain: 1, halation: 1 }; return camera ? camera.withCamera(l) : l; };
    const films = Object.keys(all.films).filter((_, i) => i % of === turn), o = {};
    if (way === 'original') {
      const original = await import('/with-original.js');
      for (const f of films) {
        const look = plain(f), slide = !!all.films[f].slide, extra = camera ? [camera.cameraOf(look, {}), 1] : [];
        const { changes } = original.originalSettings(look, slide, all.films[f].grainArea, ...extra);
        const done = await original.run({ file, pixels: original.LIMIT, look, slide, format: 'tiff', camera: extra[0], changes: slide ? changes : { ...changes, 'print_render.glare.active': false } }, new original.Clock(3e5, look, slide), () => {}).result;
        const body = done.file;
        o[f] = await hash(await body.arrayBuffer());
      }
      return o;
    }
    const w = new Worker('/app-worker.js', { type: 'module' });
    let wait = {};
    w.onmessage = ({ data: d }) => { if (d.type === 'error') wait.error?.(new Error(d.message)); wait[d.type]?.(d); };
    const get = (type) => new Promise((ok, no) => { wait = { [type]: ok, error: no }; });
    let next = get('opened'); w.postMessage({ type: 'open', file }); await next;
    for (const f of films) {
      next = get('preview'); w.postMessage({ type: 'look', look: plain(f) });
      const { image } = await next, c = new OffscreenCanvas(image.width, image.height), g = c.getContext('2d');
      g.drawImage(image, 0, 0);
      o[`${f} preview`] = await hash(g.getImageData(0, 0, c.width, c.height).data);
      next = get('saved'); w.postMessage({ type: 'save', look: plain(f), format: 'tiff' });
      o[f] = await hash(await (await next).file.arrayBuffer());
    }
    return o;
  }, [way, turn, of]);
  await browser.close();
  server.closeAllConnections(); server.close();
  return out;
}
const [a, b] = await Promise.all(roots.map(run)), names = Object.keys(a), wrong = names.filter((n) => a[n] !== b[n]);
for (const n of wrong) console.log(`FAIL ${n}: ${a[n]} became ${b[n]}`);
console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${way === 'original' ? 'Save with Original' : 'preview and Save'}, effects off: ${names.length - wrong.length} of ${names.length} identical to the earlier version, byte for byte (${new Set(names.map((n) => n.split(' ')[0])).size} films, ${new Set(Object.values(a)).size} different pictures)`);
process.exit(wrong.length || names.length !== Object.keys(b).length ? 1 : 0);
