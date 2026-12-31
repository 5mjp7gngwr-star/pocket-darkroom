// Reads the photo in a worker of its own, which is closed before developing
// starts, so its memory is given back.
import * as lab from '../lab.js';

const PREVIEW = 1440, BLOCK = 192; // as in ../app-worker.js; rows worked out at once

let next;
/** The app's camera effects, on the picture before spektrafilm gets it. It is also metered
 *  here, before the effects, and handed over at that exposure; see ../with-original.js. */
async function behindCamera(picture, source, { camera, ev }) {
  const small = await source.overview(PREVIEW, (part) => postMessage({ part }));
  const film = lab.throughCamera(picture, small, source, camera, ev), gain = 2 ** small.ev, { width, height } = film;
  let at = -1, block;
  next = (y, n) => {
    const o = new Float32Array(n * width * 3);
    for (let i = 0; i < n; i++) {
      const b = Math.floor((y + i) / BLOCK), top = b * BLOCK;
      if (b !== at) { block = film.region(0, top, width, Math.min(BLOCK, height - top)); at = b; }
      const row = (y + i - top) * width * 3;
      for (let k = 0; k < width * 3; k++) o[i * width * 3 + k] = block[row + k] * gain;
    }
    return o;
  };
  return { width, height };
}
self.onmessage = async ({ data }) => {
  try {
    if (data.open) {
      const { file, pixels, camera } = data.open;
      let source;
      if (file) {
        await lab.load();
        const reader = new FileReaderSync();
        source = lab.dngSource((o, n) => new Uint8Array(reader.readAsArrayBuffer(file.slice(o, o + n))), file.size);
      } else source = lab.syntheticSource(8064, 6048);
      const { width: W, height: H, info } = source, k = Math.min(1, Math.sqrt(pixels / (W * H)));
      // Within half a percent of the size asked for: use every pixel as it is.
      if (k > 0.9975) {
        next = (y, n) => source.region(0, y, W, n);
        const size = camera ? await behindCamera(source, source, data.open) : { width: W, height: H };
        postMessage({ ...size, info, full: [W, H] });
      } else if (file) {
        const o = await source.overview(Math.round(Math.max(W, H) * k), (part) => postMessage({ part }));
        next = (y, n) => o.data.slice(y * o.width * 3, (y + n) * o.width * 3);
        const size = camera ? await behindCamera(lab.arraySource(o.width, o.height, o.data), source, data.open) : { width: o.width, height: o.height };
        postMessage({ ...size, info, full: [W, H] });
      } else {
        const w = Math.round(W * k), h = Math.round(H * k), small = lab.syntheticSource(w, h);
        next = (y, n) => small.region(0, y, w, n);
        postMessage({ width: w, height: h, info, full: [w, h] });
      }
    } else {
      const strip = next(data.y, data.n);
      postMessage({ strip }, [strip.buffer]);
    }
  } catch (e) { postMessage({ error: e.message ?? String(e) }); }
};
