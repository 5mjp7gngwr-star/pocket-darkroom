// The darkroom: owns the photo, the engine and all rendering.
//
// The page posts what it wants to see; `pump` always works on the newest wish
// and skips the ones that were overtaken while a slider was moving.
import { Engine } from './engine.js';
import * as lab from './lab.js';
import { cameraOf } from './camera.js';
import { forget, prepare, tablesFor } from './tables.js';
import { Writer } from './output.js';

const PREVIEW = 1440, TRY = 360; // long edge in pixels: of the preview, and in the film browser
const post = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);

let engine, loaded, photo = null;
let want = {}, busy = false, saveId = 0, viewId = 0;

const ready = Promise.all([lab.load(), Engine.create('.')]).then(([, e]) => { engine = e; });
ready.then(() => post('ready'), fail);

function fail(e) {
  // After a lost device or a WASM trap the state is unusable: start over.
  const fatal = !engine || engine.lost || e instanceof WebAssembly.RuntimeError;
  post('error', { message: e?.message ?? String(e), stack: e?.stack ?? '', fatal: !!fatal });
}

async function useStocks(film, paper) {
  const key = `${film}/${paper}`;
  if (loaded === key) return;
  engine.setCalibration(...await tablesFor(film, paper));
  loaded = key;
}
const settings = (l) => ({ ev: photo.ev + l.ev, halationAmount: l.halation, grainAmount: l.grain, profile: false });
/** `source`, the photo or its small copy, as the camera hands it to the film. */
function framed(source, l) {
  const c = cameraOf(l, photo.source.info), out = lab.throughCamera(source, photo.small, photo.source, c, l.ev);
  // A cropped photo is a cut from the same film, not a smaller film.
  return [out, c?.square ? { pixelUm: engine.cal.filmFormatMm * 1000 / Math.max(source.width, source.height) } : {}];
}

const toBitmap = (data, w, h) => createImageBitmap(new ImageData(data, w, h));

// Linear ProPhoto (D50) to linear sRGB (D65), Bradford adapted.
const P2S = [2.0341926, -0.7274198, -0.3067655, -0.2288108, 1.2317292, -0.0029216, -0.0085649, -0.1532726, 1.1618390];
/** The photo without film: metered exposure and the sRGB curve, nothing else. */
function plain(lin, w, h) {
  const out = new Uint8ClampedArray(w * h * 4), g = 2 ** photo.ev, m = P2S;
  for (let i = 0, o = 0; i < lin.length; i += 3, o += 4) {
    const r = lin[i] * g, gr = lin[i + 1] * g, b = lin[i + 2] * g;
    for (let c = 0; c < 3; c++) {
      const v = m[c * 3] * r + m[c * 3 + 1] * gr + m[c * 3 + 2] * b;
      out[o + c] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
    }
    out[o + 3] = 255;
  }
  return out;
}

async function open(file) {
  photo?.source.free();
  photo = null;
  lab.closeCamera();
  const reader = new FileReaderSync();
  const source = lab.dngSource((o, n) => new Uint8Array(reader.readAsArrayBuffer(file.slice(o, o + n))), file.size);
  try {
    const small = await source.overview(PREVIEW, async (f) => {
      post('progress', { text: 'Reading photo', value: f });
      await new Promise((r) => setTimeout(r)); // let a newer choice in
      if (want.open) throw new Error('replaced');
    });
    photo = { source, small, ev: small.ev, um: 0 };
  } catch (e) {
    source.free();
    if (want.open) return;
    throw e;
  }
  const { width, height, info } = source, { small } = photo;
  const before = await toBitmap(plain(small.data, small.width, small.height), small.width, small.height);
  post('opened', { before, width, height, info }, [before]);
}

let shown; // the film in the preview
async function preview(l) {
  shown = l.film;
  await useStocks(l.film, l.paper);
  const s = photo.small, [src, size] = framed(lab.arraySource(s.width, s.height, s.data), l);
  let image;
  const r = await engine.render(src, { ...settings(l), ...size, core: PREVIEW }, async (t) => { image = await toBitmap(t.data, t.w, t.h); });
  used(r, s.data.byteLength);
  post('preview', { image, look: l }, [image]);
  post('memory', { ...memory });
}

/** One film of the browser: a small picture with the same settings. */
async function tryFilm({ id, look: l, films }) {
  await new Promise((k) => setTimeout(k)); // let a newer wish in first
  if (want.open || want.save || want.look || want.view || want.tries?.id !== id) return;
  const [film, paper] = films.shift();
  if (!films.length) want.tries = null;
  await useStocks(film, paper);
  const s = photo.small, key = JSON.stringify([l.ev, cameraOf(l)]);
  if (photo.tiny?.key !== key) { // the same light for every film
    const [src] = framed(lab.arraySource(s.width, s.height, s.data), l);
    photo.tiny = { key, um: engine.cal.filmFormatMm * 1000 / Math.max(s.width, s.height), k: Math.ceil(Math.max(src.width, src.height) / TRY) };
    Object.assign(photo.tiny, lab.shrink(src.region(0, 0, src.width, src.height), src.width, src.height, photo.tiny.k));
  }
  const t = photo.tiny;
  let image;
  const r = await engine.render(lab.arraySource(t.width, t.height, t.data), { ...settings(l), core: TRY, pixelUm: t.um * t.k }, async (p) => { image = await toBitmap(p.data, p.w, p.h); });
  used(r, s.data.byteLength);
  if (film !== shown) forget(film);
  post('tried', { id, film, image, memory: { ...memory } }, [image]);
}

/** Highest memory use so far, as far as it can be counted. */
const memory = { gpu: 0, wasm: 0, js: 0 };
function used(r, js) {
  memory.gpu = Math.max(memory.gpu, r?.gpuPeak ?? 0);
  memory.wasm = lab.wasmBytes();
  memory.js = Math.max(memory.js, js + (photo?.small.data.byteLength ?? 0));
}

/** Send one tile of a view, shrunk when the view is smaller than the photo.
 *  Whole-pixel edges on the way out leave no hairlines between tiles. */
async function sendTile(v, t, data, before) {
  const { box, size } = v, kx = size[0] / box.w, ky = size[1] / box.h;
  const x = Math.round((t.x - box.x) * kx), y = Math.round((t.y - box.y) * ky);
  const w = Math.round((t.x + t.w - box.x) * kx) - x, h = Math.round((t.y + t.h - box.y) * ky) - y;
  if (w < 1 || h < 1) return;
  let image = await toBitmap(data, t.w, t.h);
  if (w !== t.w || h !== t.h) {
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(image, 0, 0, w, h);
    image.close();
    image = c.transferToImageBitmap();
  }
  post('tile', { id: v.id, x, y, image, before }, [image]);
}
const STALE = new Error('overtaken');
const fresh = (v) => { if (v.id !== viewId) throw STALE; };

/** The visible part of the photo at full size, exactly as it will be saved. */
async function detail(v) {
  const { box, look: l } = v, core = 1024;
  try {
    await useStocks(l.film, l.paper);
    const [source, size] = framed(photo.source, l), bare = framed(photo.source, { ...l, lens: 'none', leak: 0 })[0];
    fresh(v);
    const r = await engine.render(source, { ...settings(l), ...size, core, window: box }, async (t) => { fresh(v); await sendTile(v, t, t.data, false); });
    used(r, Math.min(source.width, r.core + 2 * r.margin) * Math.min(source.height, r.core + 2 * r.margin) * 12 + r.core ** 2 * 4);
    post('sharp', { id: v.id, before: false });
    if (v.before) {
      for (let y = box.y; y < box.y + box.h; y += core) for (let x = box.x; x < box.x + box.w; x += core) {
        await new Promise((k) => setTimeout(k)); // let a newer view in
        fresh(v);
        const w = Math.min(core, box.x + box.w - x), h = Math.min(core, box.y + box.h - y);
        await sendTile(v, { x, y, w, h }, plain(bare.region(x, y, w, h), w, h), true);
      }
      post('sharp', { id: v.id, before: true });
    }
    post('memory', { ...memory });
  } catch (e) {
    if (e !== STALE) throw e;
  }
}

async function save({ id, look: l, format }) {
  if (id !== saveId) return;
  const stop = () => { if (id !== saveId) throw new Error('cancelled'); };
  await useStocks(l.film, l.paper);
  const [source, size] = framed(photo.source, l), { width: W, height: H } = source, core = 1024;
  const out = new Writer(format, W, H, core, source.info);
  const total = Math.ceil(W / core) * Math.ceil(H / core);
  let done = 0;
  try {
    post('progress', { text: 'Developing full size', value: 0 });
    const r = await engine.render(source, { ...settings(l), ...size, core }, async (t) => {
      stop();
      out.add(t);
      post('progress', { text: 'Developing full size', value: ++done / total });
    });
    stop();
    used(r, out.peak);
    post('memory', { ...memory });
    post('saved', { file: out.finish(), format, look: l });
  } catch (e) {
    if (id === saveId) throw e;
    post('cancelled');
  } finally {
    out.free();
  }
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    await ready;
    for (;;) {
      if (want.open) { const f = want.open; want = {}; await open(f); }
      else if (want.save) { const s = want.save; want.save = null; if (photo) await save(s); }
      else if (want.look && photo) { const l = want.look; want.look = null; await preview(l); }
      else if (want.view && photo) { const v = want.view; want.view = null; await detail(v); }
      else if (want.tries && photo) await tryFilm(want.tries);
      else break;
    }
  } catch (e) {
    want = {};
    fail(e);
  }
  busy = false;
}

self.onmessage = ({ data: d }) => {
  if (d.type === 'open') { saveId++; viewId = -1; want.open = d.file; }
  else if (d.type === 'look') { want.look = d.look; want.view = null; viewId = -1; }
  else if (d.type === 'try') want.tries = d.films.length ? d : null; // the newest wish; none stops it
  else if (d.type === 'whole') { want.view = null; viewId = -1; }
  else if (d.type === 'view') { want.view = d; viewId = d.id; }
  else if (d.type === 'save') want.save = { ...d, id: ++saveId };
  else if (d.type === 'cancel') { saveId++; if (want.save) { want.save = null; post('cancelled'); } }
  else if (d.type === 'close') { // Original needs the memory: give it all back
    want = {};
    saveId++; viewId = -1;
    try { engine?.device.destroy(); photo?.source.free(); } catch { /* in use: ending the worker frees it */ }
    post('closed');
    return;
  } else if (d.type === 'prepare') { prepare(d.film).catch(() => {}); return; }
  pump();
};
self.addEventListener('unhandledrejection', (e) => fail(e.reason));
