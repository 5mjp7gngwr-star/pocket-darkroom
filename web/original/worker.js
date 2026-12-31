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
  const own = Promise.all(['standins.py', 'strips.py', 'bw.py', 'bw.json', 'api.py', 'helpers.so'].map(async (n) => [n, await bytes(n)]));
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

function photoReader(file, pixels, more) {
  const w = new Worker(new URL('./decode-worker.js', import.meta.url), { type: 'module' });
  let settle;
  const ask = (m) => new Promise((ok, no) => { settle = [ok, no]; w.postMessage(m); });
  w.onmessage = ({ data }) => {
    if (data.part !== undefined) post('status', { text: `Reading the photo… ${Math.round(data.part * 100)}%`, stage: 'Reading the photo', part: data.part });
    else if (data.error) settle[1](new Error(data.error));
    else settle[0](data);
  };
  w.onerror = (e) => settle?.[1](new Error(e.message || 'the photo reader stopped'));
  return { open: () => ask({ open: { file, pixels, ...more } }), strip: async (y, n) => (await ask({ y, n })).strip, close: () => w.terminate() };
}

/** The preview comes from the finished file, as plain bytes. No canvas is used
 *  here: Safari can carry out drawImage after its source has been overwritten. */
async function readBack(file, orientation) {
  const r = api.read_back(new Uint8Array(await file.arrayBuffer()), orientation, 1400, 512);
  const part = (i) => {
    const p = r.get(i), b = p.getBuffer('u8'), data = new Uint8ClampedArray(b.data); // a copy of its own
    b.release(); p.destroy();
    return { data, width: r.get(i + 1), height: r.get(i + 2) };
  };
  try { return { view: part(0), zoom: part(3), difference: r.get(6) }; } finally { r.destroy(); }
}

let quit = false;
/** Throws once the page has deleted its `alive` file; see ../stop.js. */
function watcher(alive) {
  const there = () => { try { const x = new XMLHttpRequest(); x.open('GET', alive, false); x.send(); return x.response.length === 1; } catch { return false; } };
  let last = performance.now();
  if (!alive || !there()) return () => {}; // cannot be told: carry on to the end
  return () => {
    if (performance.now() - last < 100) return;
    last = performance.now();
    if (!there()) { quit = true; throw new Error('cancelled'); }
  };
}

async function develop({ file, pixels, film, paper, changes, format, alive, camera, ev }) {
  const pulse = watcher(alive);
  const t0 = performance.now(), before = heap(), reader = photoReader(file, pixels, { camera, ev });
  let photo, source;
  try {
    post('status', { text: 'Reading the photo…', stage: 'Reading the photo', part: 0 });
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

  let W, H, writer, block, filled = 0;
  const peaks = {};
  const opened = (h, w, n) => {
    W = w; H = h;
    const rows = n * Math.ceil(64 / n);
    writer = new Writer(format, W, H, rows, source.info);
    block = new Uint8Array(W * 3 * rows);
  };
  const sink = (y, data) => {
    const b = data.getBuffer('u8');
    block.set(b.data, filled);
    filled += b.data.length;
    b.release();
    if (filled === block.length || y + b.shape[0] / (W * 3) === H) { writer.file.add(block.slice(0, filled)); filled = 0; }
  };
  let shown = 0;
  const tick = (stage, part) => {
    peaks[stage] = heap();
    if (performance.now() - shown > 200 || part === 0) {
      shown = performance.now();
      post('status', { text: part > 0 ? `${stage}… ${Math.round(part * 100)}%` : `${stage}…`, stage, part });
    }
  };
  let times;
  try {
    times = JSON.parse(api.develop(photo, film, paper, JSON.stringify(changes), tick, opened, sink, pulse));
  } finally { photo.destroy(); }
  const saved = writer.finish();
  writer.free();
  post('status', { text: 'Checking the finished file…', stage: 'Checking the finished file', part: 0 });
  let pictures = null, fault = '';
  try { pictures = await readBack(saved, source.info.orientation ?? 1); } catch (e) { fault = String(e.message ?? e).trim().split('\n').at(-1); }
  post('done', { pictures, fault, file: saved, width: W, height: H, source: { width: source.width, height: source.height, full: source.full, info: source.info },
    times: { 'Reading the photo': reading / 1000, ...times }, total: (performance.now() - t0) / 1000,
    memory: { before, peak: heap(), unpacked, peaks } }, pictures ? [pictures.view.data.buffer, pictures.zoom.data.buffer] : []);
}

self.onmessage = async ({ data }) => {
  if (data.type === 'quit') { quit = true; post('idle'); return; }
  try {
    if (data.type === 'start') await start();
    if (data.type === 'describe') post('settings', { id: data.id, list: JSON.parse(api.describe(data.film, data.paper)) });
    if (data.type === 'develop') await develop(data);
  } catch (e) {
    if (quit) return;
    const text = String(e.message ?? e).trim(), last = text.split('\n').at(-1);
    const memory = /MemoryError|_ArrayMemoryError|out of memory/i.test(text);
    // Python's memory never shrinks, so begin afresh after running out.
    post('error', { message: memory ? 'Not enough memory for a photo of this size. Try a smaller size.' : last, detail: text, fatal: memory || data.type === 'start' || !!e.pyodide_fatal_error });
  }
};
