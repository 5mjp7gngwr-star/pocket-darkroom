// Speed test: runs everything off the main thread and times each stage.
import { Engine } from './engine.js';
import * as lab from './lab.js';
import { tablesFor } from './tables.js';
import { Writer } from './output.js';

let engine, calKey;
const post = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);

async function run({ file, synthetic, film, paper, options, ev, save, onDevice }) {
  const times = {}, t0 = performance.now();
  let mark = t0;
  const lap = (n) => { const t = performance.now(); times[n] = t - mark; mark = t; };
  if (!engine) {
    post('status', { text: 'Starting WebGPU and WebAssembly…' });
    await lab.load();
    engine = await Engine.create('.');
    lap('start-up (first run only)');
  }
  const key = `${film}:${paper}:${onDevice}`;
  if (calKey !== key) {
    post('status', { text: 'Calibrating film and paper…' });
    if (onDevice) {
      await lab.calibrationFiles(film, paper);
      lap('calibration data download');
      engine.setCalibration(...lab.calibrate(film, paper));
      lap('film calibration (calculated here)');
    } else {
      engine.setCalibration(...await tablesFor(film, paper));
      lap('film calibration (prepared tables)');
    }
    calKey = key;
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
    let done = 0, js = 0;
    const out = save && new Writer(save, W, H, core, source.info.orientation ?? 1);
    const r = await engine.render(source, { ...options, ev: ae + ev }, async (t) => {
      const bmp = await createImageBitmap(new ImageData(t.data, t.w, t.h));
      ctx.drawImage(bmp, t.x * k, t.y * k, t.w * k, t.h * k);
      zc.drawImage(bmp, t.x - zx, t.y - zy);
      bmp.close();
      if (out) out.add(t);
      js = Math.max(js, out ? out.peak : t.data.length);
      post('status', { text: `Developing tile ${++done} of ${total}…` });
    });
    const st = source.stats();
    const inTile = Math.min(W, r.core + 2 * r.margin) * Math.min(H, r.core + 2 * r.margin) * 12;
    Object.assign(times, r.times);
    const a = view.transferToImageBitmap(), z = zoom.transferToImageBitmap();
    post('done', {
      view: a, zoom: z, zoomAt: [zx, zy], file: out ? out.finish() : null, ae, times, total: performance.now() - t0,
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
