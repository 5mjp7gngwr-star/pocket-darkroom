// Runs the original Python spektrafilm in Pyodide, away from the page.
import { loadPyodide } from './engine/pyodide.mjs';
import * as lab from '../lab.js';
import { Writer } from '../output.js';

const post = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);
const LIB = '/lib/python3.14/site-packages', HOME = '/home/pyodide';
let py, api, unpacked = 0;
const heap = () => py._module.HEAPU8.length;

async function bytes(path) {
  const r = await fetch(new URL(path, import.meta.url));
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function start() {
  const times = {};
  let t = performance.now();
  const lap = (n) => { const now = performance.now(); times[n] = now - t; t = now; };
  post('status', { text: 'Loading Python (46 MB on the first visit)…' });
  const files = Promise.all(['engine/libraries.zip', 'engine/spektrafilm.zip'].map(bytes));
  const own = Promise.all(['standins.py', 'strips.py', 'api.py', 'helpers.so'].map(async (n) => [n, await bytes(n)]));
  files.catch(() => {}); own.catch(() => {}); // reported where they are awaited
  py = await loadPyodide({ indexURL: new URL('./engine/', import.meta.url).href });
  lap('Python');
  for (const f of await files) py.unpackArchive(f, 'zip', { extractDir: LIB });
  for (const [n, f] of await own) py.FS.writeFile(`${HOME}/${n}`, f);
  lap('Downloading and unpacking');
  post('status', { text: 'Starting spektrafilm…' });
  api = await py.runPythonAsync(`
import warnings; warnings.simplefilter("ignore")
import standins
_lib = standins.install("${HOME}/helpers.so")
import api
api`);
  unpacked = py.runPython(`
import os
sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk("${LIB}") for f in fs)`);
  await lab.load();
  lap('Starting spektrafilm');
  const replaced = JSON.parse(py.runPython('import json, strips; json.dumps({**standins.REPLACED, **strips.REPLACED})'));
  post('started', { times, heap: heap(), replaced });
}

function photoReader(file, pixels) {
  const w = new Worker(new URL('./decode-worker.js', import.meta.url), { type: 'module' });
  let settle;
  const ask = (m) => new Promise((ok, no) => { settle = [ok, no]; w.postMessage(m); });
  w.onmessage = ({ data }) => {
    if (data.part !== undefined) post('status', { text: `Reading the photo… ${Math.round(data.part * 100)}%` });
    else if (data.error) settle[1](new Error(data.error));
    else settle[0](data);
  };
  w.onerror = (e) => settle?.[1](new Error(e.message || 'the photo reader stopped'));
  return { open: () => ask({ open: { file, pixels } }), strip: async (y, n) => (await ask({ y, n })).strip, close: () => w.terminate() };
}

async function develop({ file, pixels, film, paper, changes, format }) {
  const t0 = performance.now(), before = heap(), reader = photoReader(file, pixels);
  let photo, source;
  try {
    post('status', { text: 'Reading the photo…' });
    source = await reader.open();
    photo = api.Photo(source.height, source.width);
    const N = photo.rows, flat = photo.flat, room = source.width * 3;
    for (let y = 0; y < source.height; y += N) {
      const n = Math.min(N, source.height - y), strip = await reader.strip(y, n), b = flat.getBuffer('f32');
      b.data.set(strip.subarray(0, n * room));
      b.release();
      photo.put(y, n);
    }
    flat.destroy();
  } finally { reader.close(); }
  const reading = performance.now() - t0;

  let W, H, rows, writer, block, filled = 0, view, zoom, scale, strip;
  const D = 512, peaks = {};
  const opened = (h, w, n) => {
    W = w; H = h; rows = n * Math.ceil(64 / n);
    writer = new Writer(format, W, H, rows, source.info);
    block = new Uint8Array(W * 3 * rows);
    scale = Math.min(1, 1400 / Math.max(W, H));
    view = new OffscreenCanvas(Math.max(1, Math.round(W * scale)), Math.max(1, Math.round(H * scale)));
    zoom = new OffscreenCanvas(Math.min(D, W), Math.min(D, H));
    strip = new OffscreenCanvas(W, rows);
  };
  const flush = (y) => { // y: the first row of the block
    const n = filled / (W * 3), part = block.subarray(0, filled), rgba = new ImageData(W, n);
    for (let i = 0, o = 0; i < filled; i += 3, o += 4) { rgba.data[o] = part[i]; rgba.data[o + 1] = part[i + 1]; rgba.data[o + 2] = part[i + 2]; rgba.data[o + 3] = 255; }
    strip.getContext('2d').putImageData(rgba, 0, 0);
    const c = view.getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.drawImage(strip, 0, 0, W, n, 0, y * scale, W * scale, n * scale);
    zoom.getContext('2d').drawImage(strip, 0, 0, W, n, -((W - zoom.width) >> 1), y - ((H - zoom.height) >> 1), W, n);
    writer.file.add(part.slice());
    filled = 0;
  };
  const sink = (y, data) => {
    const b = data.getBuffer('u8');
    block.set(b.data, filled);
    filled += b.data.length;
    b.release();
    const end = y + b.shape[0] / (W * 3);
    if (filled === block.length || end === H) flush(end - filled / (W * 3));
  };
  let shown = 0;
  const tick = (stage, part) => {
    peaks[stage] = heap();
    if (performance.now() - shown > 200 || part === 0) {
      shown = performance.now();
      post('status', { text: part > 0 ? `${stage}… ${Math.round(part * 100)}%` : `${stage}…` });
    }
  };
  let times;
  try {
    times = JSON.parse(api.develop(photo, film, paper, JSON.stringify(changes), tick, opened, sink));
  } finally { photo.destroy(); }
  const saved = writer.finish();
  writer.free();
  const a = view.transferToImageBitmap(), b = zoom.transferToImageBitmap();
  post('done', { view: a, zoom: b, file: saved, width: W, height: H, source: { width: source.width, height: source.height, full: source.full, info: source.info },
    times: { 'Reading the photo': reading / 1000, ...times }, total: (performance.now() - t0) / 1000,
    memory: { before, peak: heap(), unpacked, peaks } }, [a, b]);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') await start();
    if (data.type === 'describe') post('settings', { id: data.id, list: JSON.parse(api.describe(data.film, data.paper)) });
    if (data.type === 'develop') await develop(data);
  } catch (e) {
    const text = String(e.message ?? e).trim(), last = text.split('\n').at(-1);
    const memory = /MemoryError|_ArrayMemoryError|out of memory/i.test(text);
    // Python's memory never shrinks, so begin afresh after running out.
    post('error', { message: memory ? 'Not enough memory for a photo of this size. Try a smaller size.' : last, detail: text, fatal: memory || data.type === 'start' || !!e.pyodide_fatal_error });
  }
};
