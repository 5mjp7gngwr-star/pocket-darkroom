// Full-size files, written strip by strip as the tiles arrive.
import { JpegWriter } from './pkg/pd_engine.js';

export const JPEG_QUALITY = 95;

/** Uncompressed 8-bit TIFF assembled from strips, so no full-size buffer. */
class Tiff {
  type = 'image/tiff';
  constructor(w, h, rows, orientation, taken) { Object.assign(this, { w, h, rows, orientation, taken, parts: [], size: 8 }); this.offs = []; }
  add(strip) { this.offs.push([this.size, strip.length]); this.parts.push(new Blob([strip])); this.size += strip.length; }
  finish() {
    // Tags as [id, type, count, value or bytes], for this file and its EXIF block.
    const text = (t, s) => [t, 2, s.length + 1, new TextEncoder().encode(`${s}\0`)];
    const longs = (v) => new Uint8Array(new Uint32Array(v).buffer); // little-endian, like every device this runs on
    const [date, zone, frac] = this.taken, n = this.offs.length;
    const exif = [[0x9000, 7, 4, new TextEncoder().encode('0232')], text(0x9003, date), text(0x9004, date),
      ...(zone ? [text(0x9011, zone), text(0x9012, zone)] : []), ...(frac ? [text(0x9291, frac), text(0x9292, frac)] : [])];
    const main = [[256, 4, 1, this.w], [257, 4, 1, this.h], [258, 3, 3, new Uint8Array([8, 0, 8, 0, 8, 0])], [259, 3, 1, 1], [262, 3, 1, 2],
      [273, 4, n, n === 1 ? this.offs[0][0] : longs(this.offs.map((o) => o[0]))], [274, 3, 1, this.orientation], [277, 3, 1, 3], [278, 4, 1, this.rows],
      [279, 4, n, n === 1 ? this.offs[0][1] : longs(this.offs.map((o) => o[1]))], [284, 3, 1, 1], ...(date ? [[34665, 4, 1, 0]] : [])];
    const base = this.size + this.size % 2, bytes = [];
    const ifd = (tags) => {
      const at = base + bytes.length, extra = [], b = new DataView(new ArrayBuffer(2 + tags.length * 12 + 4));
      b.setUint16(0, tags.length, true);
      tags.forEach(([t, ty, c, v], i) => {
        const p = 2 + i * 12;
        b.setUint16(p, t, true); b.setUint16(p + 2, ty, true); b.setUint32(p + 4, c, true);
        if (typeof v === 'number') b.setUint32(p + 8, v, true);
        else if (v.length <= 4) v.forEach((x, k) => b.setUint8(p + 8 + k, x));
        else {
          b.setUint32(p + 8, at + b.byteLength + extra.length, true);
          for (const x of v) extra.push(x);
          if (extra.length % 2) extra.push(0);
        }
      });
      bytes.push(...new Uint8Array(b.buffer), ...extra);
      return at;
    };
    if (date) main.at(-1)[3] = ifd(exif);
    const start = ifd(main), b = new Uint8Array([...Array(this.size % 2).fill(0), ...bytes]);
    const head = new DataView(new ArrayBuffer(8));
    head.setUint16(0, 0x4949); head.setUint16(2, 42, true); head.setUint32(4, start, true);
    return new Blob([head, ...this.parts, b], { type: this.type });
  }
  free() { this.parts = []; }
}

class Jpeg {
  type = 'image/jpeg';
  constructor(w, h, orientation, taken) { this.w = w; this.parts = []; this.enc = new JpegWriter(w, h, JPEG_QUALITY, orientation, taken); }
  flush() { this.parts.push(new Blob([this.enc.take()])); }
  add(strip) {
    const step = this.w * 3 * 64; // small bites keep the copy inside WASM small
    for (let o = 0; o < strip.length; o += step) this.enc.push(strip.subarray(o, o + step));
    this.flush();
  }
  finish() { this.enc.finish(); this.flush(); this.free(); return new Blob(this.parts, { type: this.type }); }
  free() { this.enc?.free(); this.enc = null; }
}

/** Collects RGBA tiles (left to right, top to bottom) into full-width strips. */
export class Writer {
  constructor(format, w, h, core, info) {
    const orientation = info.orientation ?? 1, taken = info.taken ?? ['', '', ''];
    this.w = w;
    this.peak = 0;
    this.file = format === 'tiff' ? new Tiff(w, h, Math.min(core, h), orientation, taken) : new Jpeg(w, h, orientation, taken);
  }
  add(t) {
    const W = this.w;
    this.strip ??= new Uint8Array(W * t.h * 3);
    this.peak = Math.max(this.peak, this.strip.length + t.data.length);
    for (let j = 0, s = 0; j < t.h; j++) {
      let o = (j * W + t.x) * 3;
      for (let i = 0; i < t.w; i++, s += 4, o += 3) {
        this.strip[o] = t.data[s]; this.strip[o + 1] = t.data[s + 1]; this.strip[o + 2] = t.data[s + 2];
      }
    }
    if (t.x + t.w === W) { this.file.add(this.strip); this.strip = null; }
  }
  finish() { return this.file.finish(); }
  free() { this.file.free(); }
}
