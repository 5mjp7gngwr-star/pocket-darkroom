// Full-size files, written strip by strip as the tiles arrive.
import { JpegWriter } from './pkg/pd_engine.js';

export const JPEG_QUALITY = 95;

/** Uncompressed 8-bit TIFF assembled from strips, so no full-size buffer. */
class Tiff {
  type = 'image/tiff';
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
    return new Blob([head, ...this.parts, b], { type: this.type });
  }
  free() { this.parts = []; }
}

class Jpeg {
  type = 'image/jpeg';
  constructor(w, h, orientation) { this.w = w; this.parts = []; this.enc = new JpegWriter(w, h, JPEG_QUALITY, orientation); }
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
  constructor(format, w, h, core, orientation) {
    this.w = w;
    this.peak = 0;
    this.file = format === 'tiff' ? new Tiff(w, h, Math.min(core, h), orientation) : new Jpeg(w, h, orientation);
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
