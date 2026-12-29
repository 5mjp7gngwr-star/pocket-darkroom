// The darkroom: owns the photo, the engine and all rendering.
//
// The page posts what it wants to see; `pump` always works on the newest wish
// and skips the ones that were overtaken while a slider was moving.
import { Engine } from './engine.js';
import * as lab from './lab.js';
import { prepare, tablesFor } from './tables.js';
import { Writer } from './output.js';

const PREVIEW = 1440; // long edge in pixels
const post = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);

let engine, loaded, photo = null, look = null;
let want = {}, busy = false, saveId = 0;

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

async function preview(l) {
  await useStocks(l.film, l.paper);
  const s = photo.small, src = lab.arraySource(s.width, s.height, s.data);
  let image;
  const r = await engine.render(src, { ...settings(l), core: PREVIEW }, async (t) => { image = await toBitmap(t.data, t.w, t.h); });
  post('preview', { image, look: l, note: r.note }, [image]);
}

/** A part of the photo at full size, exactly as it will be saved. */
async function detail(l, box) {
  await useStocks(l.film, l.paper);
  const { source } = photo, { x, y, w, h } = box;
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
  await engine.render(source, { ...settings(l), core: 1024, window: box }, async (t) => {
    const b = await toBitmap(t.data, t.w, t.h);
    c.drawImage(b, t.x - x, t.y - y);
    b.close();
  });
  const image = canvas.transferToImageBitmap();
  const before = await toBitmap(plain(source.region(x, y, w, h), w, h), w, h);
  post('detail', { image, before, box, look: l }, [image, before]);
}

async function save({ id, look: l, format }) {
  if (id !== saveId) return;
  const stop = () => { if (id !== saveId) throw new Error('cancelled'); };
  await useStocks(l.film, l.paper);
  const { source } = photo, { width: W, height: H } = source, core = 1024;
  const out = new Writer(format, W, H, core, source.info.orientation ?? 1);
  const total = Math.ceil(W / core) * Math.ceil(H / core);
  let done = 0;
  try {
    post('progress', { text: 'Developing full size', value: 0 });
    await engine.render(source, { ...settings(l), core }, async (t) => {
      stop();
      out.add(t);
      post('progress', { text: 'Developing full size', value: ++done / total });
    });
    stop();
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
      else if (want.look && photo) {
        look = want.look;
        const box = want.box;
        want.look = null;
        await (box ? detail(look, box) : preview(look));
      } else break;
    }
  } catch (e) {
    want = {};
    fail(e);
  }
  busy = false;
}

self.onmessage = ({ data: d }) => {
  if (d.type === 'open') { saveId++; want.open = d.file; }
  else if (d.type === 'look') { want.look = d.look; want.box = d.box; }
  else if (d.type === 'save') want.save = { ...d, id: ++saveId };
  else if (d.type === 'cancel') { saveId++; if (want.save) { want.save = null; post('cancelled'); } }
  else if (d.type === 'prepare') { prepare(d.film).catch(() => {}); return; }
  pump();
};
self.addEventListener('unhandledrejection', (e) => fail(e.reason));
