// WASM side: on-device calibration and image sources.
import init, * as wasm from './pkg/pd_engine.js';

const loaded = new Set();

async function need(path) {
  if (loaded.has(path)) return;
  const r = await fetch(`./data/${path}`);
  if (!r.ok) throw new Error(`Missing data file ${path} (${r.status})`);
  wasm.put_file(path, new Uint8Array(await r.arrayBuffer()));
  loaded.add(path);
}

export async function load() {
  await init();
  return wasm;
}

/** Everything `calibrate` needs. The app uses the prepared tables instead. */
export function calibrationFiles(film, paper) {
  return Promise.all([need(`profiles/${film}.json`), need(`profiles/${paper}.json`),
    need('filters/neutral_print_filters.json'), need('luts/spectral_upsampling/irradiance_xy_tc.npy')]);
}

export function calibrate(film, paper) {
  const c = wasm.calibrate(film, paper, 0);
  const out = [JSON.parse(c.json), c.tables];
  c.free();
  return out;
}

/** A DNG read on demand; `read(offset, length)` returns a Uint8Array. */
export function dngSource(read, size) {
  const d = new wasm.DngFile(read, size), info = JSON.parse(d.info);
  return {
    width: info.width, height: info.height, info,
    region: (x, y, w, h) => d.region(x, y, w, h),
    meter: () => d.autoexposure_ev(),
    /** Small preview image and exposure in one pass; `tick(0..1)` reports progress. */
    async overview(max, tick) {
      const n = d.overview_begin(max);
      for (let i = 0; i < n; i++) { d.overview_step(i); await tick?.((i + 1) / n); }
      const o = d.overview_end(), r = { width: o.width, height: o.height, ev: o.ev, data: o.data };
      o.free();
      return r;
    },
    stats: () => JSON.parse(d.stats),
    free: () => d.free(),
  };
}

/** Interleaved linear ProPhoto floats already in memory (tests). */
export function arraySource(width, height, data) {
  return {
    width, height, info: { kind: 'array' }, stats: () => ({}), free() {},
    meter: () => wasm.autoexposure_ev(width, height, data),
    region(x, y, w, h) {
      if (w === width && h === height) return data;
      const o = new Float32Array(w * h * 3);
      for (let j = 0; j < h; j++) o.set(data.subarray(((y + j) * width + x) * 3, ((y + j) * width + x + w) * 3), j * w * 3);
      return o;
    },
  };
}

let effects, seen; // keeps the soft picture it made, so that a preview, its tiles and the saved file share it
/**
 * What the camera `c` (see camera.js) lets through to the film, in place of `source`.
 * `small` is the photo's overview, `full` the photo itself; `source` may be either of
 * them, or another size of it. `ev`: the exposure set by hand. Metering has already
 * been done, on the photo without the camera.
 */
export function throughCamera(source, small, full, c, ev = 0) {
  if (!c) return source;
  const { width: W, height: H } = source, [fx, fy, width, height] = wasm.camera_frame(W, H, c.square);
  const out = { ...source, width, height, region: (x, y, w, h) => source.region(fx + x, fy + y, w, h) };
  if (c.lens === 'none' && !c.leak) return out;
  // Leaked light does not pass the lens, so the exposure setting must not change it.
  const set = JSON.stringify({ ...c, grey: 0.184 / 2 ** (small.ev + ev) }), size = [small.width, small.height, full.width, full.height];
  const ready = () => {
    if (seen !== small) { closeCamera(); effects = new wasm.CameraEffects(); seen = small; } // another photo
    if (effects.set(set, ...size)) effects.prepare(small.width, small.height, small.data, full.width, full.height);
  };
  ready();
  out.region = (x, y, w, h) => {
    ready();
    const need = effects.needs(W, H, x, y, w, h);
    return effects.region(W, H, x, y, w, h, need.length ? source.region(...need) : new Float32Array(0), need);
  };
  return out;
}
/** Forget the soft picture. */
export function closeCamera() { effects?.free(); effects = seen = null; }

/** Averages of `k` by `k` pixels. */
export function shrink(d, w, h, k) {
  const W = Math.max(1, Math.floor(w / k)), H = Math.max(1, Math.floor(h / k)), o = new Float32Array(W * H * 3);
  for (let y = 0; y < H * k; y++) for (let x = 0; x < W * k; x++) {
    const i = (y * w + x) * 3, j = (Math.floor(y / k) * W + Math.floor(x / k)) * 3;
    for (let c = 0; c < 3; c++) o[j + c] += d[i + c] / (k * k);
  }
  return { width: W, height: H, data: o };
}

/** Procedural scene for speed and memory tests without a file. */
export function syntheticSource(width, height) {
  return {
    width, height, info: { kind: 'synthetic' }, stats: () => ({}), free() {},
    meter: () => 0,
    region(x0, y0, w, h) {
      const o = new Float32Array(w * h * 3);
      for (let j = 0, i = 0; j < h; j++) {
        const y = (y0 + j) / height;
        for (let k = 0; k < w; k++, i += 3) {
          const x = (x0 + k) / width;
          const v = 0.02 * 2 ** (6 * x), r = Math.hypot((x - 0.5) * width / height, y - 0.5);
          const lamp = r < 0.03 ? 30 : 0;
          o[i] = v * (0.6 + 0.6 * y) + lamp;
          o[i + 1] = v * (1.1 - 0.4 * y) + lamp;
          o[i + 2] = v * (0.8 + 0.3 * Math.sin(12 * y)) + lamp;
        }
      }
      return o;
    },
  };
}
export const wasmBytes = () => wasm.wasm_bytes();
