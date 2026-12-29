// WASM side: data files, calibration cache and image sources.
import init, * as wasm from './pkg/pd_engine.js';

export const FILMS = {
  kodak_portra_400: 'Kodak Portra 400', kodak_gold_200: 'Kodak Gold 200',
  kodak_ektar_100: 'Kodak Ektar 100', fujifilm_pro_400h: 'Fujifilm Pro 400H',
};
const PRINT = 'kodak_portra_endura';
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

export async function calibrate(film, ev) {
  await Promise.all([need(`profiles/${film}.json`), need(`profiles/${PRINT}.json`),
    need('filters/neutral_print_filters.json'), need('luts/spectral_upsampling/irradiance_xy_tc.npy')]);
  const c = wasm.calibrate(film, PRINT, ev);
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
