// Runs everything off the main thread; the page only draws results.
import { Engine } from './engine.js';
import * as lab from './lab.js';

let engine, calKey;
const post = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);

/** Uncompressed 8-bit TIFF assembled from strips, so no full-size buffer. */
class Tiff {
  constructor(w, h, rows, orientation) { Object.assign(this, { w, h, rows, orientation, parts: [], size: 8 }); this.offs = []; }
  add(strip) { this.offs.push([this.size, strip.length]); this.parts.push(new Blob([strip])); this.size += strip.length; }
  finish() {
    const n = this.offs.length, count = 11, pad = this.size % 2;
    const base = this.size + pad, b = new DataView(new ArrayBuffer(pad + 2 + count * 12 + 4 + 6 + n * 8));
    const bits = base + 2 + count * 12 + 4, so = bits + 6, sc = so + n * 4;
    let p = pad;
    const u16 = (v) => { b.setUint16(p, v, true); p += 2; }, u32 = (v) => { b.setUint32(p, v, true); p += 4; };
    const tag = (t, ty, c, v) => { u16(t); u16(ty); u32(c); u32(v); };
    u16(count);
    tag(256, 4, 1, this.w); tag(257, 4, 1, this.h); tag(258, 3, 3, bits); tag(259, 3, 1, 1); tag(262, 3, 1, 2);
    tag(273, 4, n, n === 1 ? this.offs[0][0] : so); tag(274, 3, 1, this.orientation); tag(277, 3, 1, 3);
    tag(278, 4, 1, this.rows); tag(279, 4, n, n === 1 ? this.offs[0][1] : sc); tag(284, 3, 1, 1);
    u32(0); u16(8); u16(8); u16(8);
    this.offs.forEach((o) => u32(o[0])); this.offs.forEach((o) => u32(o[1]));
    const head = new DataView(new ArrayBuffer(8));
    head.setUint16(0, 0x4949); head.setUint16(2, 42, true); head.setUint32(4, base, true);
    return new Blob([head, ...this.parts, b], { type: 'image/tiff' });
  }
}

async function run({ file, synthetic, film, options, ev, save }) {
  const times = {}, t0 = performance.now();
  let mark = t0;
  const lap = (n) => { const t = performance.now(); times[n] = t - mark; mark = t; };
  if (!engine) {
    post('status', { text: 'Starting WebGPU and WebAssembly…' });
    await lab.load();
    engine = await Engine.create('.');
    lap('start-up (first run only)');
  }
  const key = `${film}:${ev}`;
  if (calKey !== key) {
    post('status', { text: 'Calibrating film and paper…' });
    engine.setCalibration(...await lab.calibrate(film, ev));
    calKey = key;
    lap('film calibration');
  }
  let source;
  if (file) {
    const reader = new FileReaderSync();
    source = lab.dngSource((o, n) => new Uint8Array(reader.readAsArrayBuffer(file.slice(o, o + n))), file.size);
  } else {
    source = lab.syntheticSource(synthetic[0], synthetic[1]);
  }
  try {
    post('info', { info: { ...source.info, width: source.width, height: source.height }, gpu: engine.adapterInfo });
    post('status', { text: 'Metering…' });
    const ae = source.meter();
    lap('open + metering');
    const { width: W, height: H } = source;
    const k = Math.min(1, 1400 / Math.max(W, H));
    const view = new OffscreenCanvas(Math.round(W * k), Math.round(H * k)), ctx = view.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    // 1:1 inspection crop centred on the junction of four tiles.
    const core = options.core, D = 512;
    const near = (n) => (n > core ? Math.min(Math.round(n / 2 / core) || 1, Math.ceil(n / core) - 1) * core : n >> 1);
    const zx = Math.max(0, Math.min(W - D, near(W) - D / 2)), zy = Math.max(0, Math.min(H - D, near(H) - D / 2));
    const zoom = new OffscreenCanvas(D, D), zc = zoom.getContext('2d');
    const total = Math.ceil(W / core) * Math.ceil(H / core);
    let done = 0, tiff = save && new Tiff(W, H, Math.min(core, H), source.info.orientation ?? 1), strip = null, js = 0;
    const r = await engine.render(source, { ...options, ev: ae }, async (t) => {
      const bmp = await createImageBitmap(new ImageData(t.data, t.w, t.h));
      ctx.drawImage(bmp, t.x * k, t.y * k, t.w * k, t.h * k);
      zc.drawImage(bmp, t.x - zx, t.y - zy);
      bmp.close();
      if (tiff) {
        if (!strip) { strip = new Uint8Array(W * t.h * 3); js = Math.max(js, strip.length); }
        for (let j = 0, s = 0; j < t.h; j++) {
          let o = (j * W + t.x) * 3;
          for (let i = 0; i < t.w; i++, s += 4, o += 3) { strip[o] = t.data[s]; strip[o + 1] = t.data[s + 1]; strip[o + 2] = t.data[s + 2]; }
        }
        if (t.x + t.w === W) { tiff.add(strip); strip = null; }
      }
      js = Math.max(js, (strip?.length ?? 0) + t.data.length);
      post('status', { text: `Developing tile ${++done} of ${total}…` });
    });
    const st = source.stats();
    const inTile = Math.min(W, r.core + 2 * r.margin) * Math.min(H, r.core + 2 * r.margin) * 12;
    Object.assign(times, r.times);
    const a = view.transferToImageBitmap(), z = zoom.transferToImageBitmap();
    post('done', {
      view: a, zoom: z, zoomAt: [zx, zy], tiff: tiff ? tiff.finish() : null, ae, times, total: performance.now() - t0,
      tiles: r.tiles, margin: r.margin, core: r.core, pixelUm: r.pixelUm, note: r.note, stats: st, orientation: source.info.orientation ?? 1,
      memory: { gpu: r.gpuPeak, wasm: lab.wasmBytes(), js: js + inTile, cache: st.cachePeak ?? 0 },
    }, [a, z]);
  } finally {
    source.free();
  }
}

self.onmessage = async ({ data }) => {
  try {
    await run(data);
  } catch (e) {
    // After a lost device or a WASM trap the state is unusable: start over.
    const fatal = engine?.lost || e instanceof WebAssembly.RuntimeError;
    post('error', { message: e?.message ?? String(e), stack: e?.stack ?? '', fatal: !!fatal });
  }
};
self.addEventListener('unhandledrejection', (e) => post('error', { message: String(e.reason?.message ?? e.reason), stack: e.reason?.stack ?? '' }));
