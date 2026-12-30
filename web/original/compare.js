// Compares two pictures of the same size (RGBA bytes).
// Safari may add slight noise to what a page reads back from a canvas, most of
// all in Private tabs, so the verdict rests on averages over 16-pixel blocks.
export function compare(a, b, w, h) {
  const B = 16;
  let other = 0, sum = 0, worst = 0, blocks = 0;
  for (let y = 0; y < h; y += B) for (let x = 0; x < w; x += B) {
    const d = [0, 0, 0], x1 = Math.min(w, x + B), y1 = Math.min(h, y + B);
    for (let j = y; j < y1; j++) for (let i = x; i < x1; i++) {
      const o = (j * w + i) * 4, r = a[o] - b[o], g = a[o + 1] - b[o + 1], c = a[o + 2] - b[o + 2];
      if (r || g || c) other++;
      d[0] += r; d[1] += g; d[2] += c;
    }
    const off = Math.max(...d.map(Math.abs)) / ((x1 - x) * (y1 - y));
    sum += off; blocks++;
    worst = Math.max(worst, off);
  }
  return { identical: 1 - other / (w * h), mean: sum / blocks, worst, ok: sum / blocks <= 3 && worst <= 12 };
}
