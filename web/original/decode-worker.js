// Reads the photo in a worker of its own, which is closed before developing
// starts, so its memory is given back.
import * as lab from '../lab.js';

let next;
self.onmessage = async ({ data }) => {
  try {
    if (data.open) {
      const { file, pixels } = data.open;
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
        postMessage({ width: W, height: H, info, full: [W, H] });
      } else if (file) {
        const o = await source.overview(Math.round(Math.max(W, H) * k), (part) => postMessage({ part }));
        next = (y, n) => o.data.slice(y * o.width * 3, (y + n) * o.width * 3);
        postMessage({ width: o.width, height: o.height, info, full: [W, H] });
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
