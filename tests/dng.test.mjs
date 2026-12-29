// Decoder checks in Node with the shipped WASM: node dng.test.mjs DIR
import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2], pkg = path.resolve(import.meta.dirname, '../web/pkg');
const m = await import(`${pkg}/pd_engine.js`);
await m.default({ module_or_path: fs.readFileSync(`${pkg}/pd_engine_bg.wasm`) });
const open = (b) => new m.DngFile((o, n) => new Uint8Array(b.subarray(o, o + n)), b.length);
const truth = JSON.parse(fs.readFileSync(`${dir}/truth.json`));
let bad = 0;
const check = (ok, text) => { bad += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
for (const [name, tol] of Object.entries(truth)) {
  const d = open(fs.readFileSync(`${dir}/${name}.dng`)), i = JSON.parse(d.info), W = i.width, H = i.height;
  const f = fs.readFileSync(`${dir}/${name}.f32`), ref = new Float32Array(f.buffer, f.byteOffset, f.length / 4);
  const t = performance.now(), full = d.region(0, 0, W, H), ms = performance.now() - t;
  let max = 0, sum = 0;
  for (let k = 0; k < ref.length; k++) { const e = Math.abs(full[k] - ref[k]); max = Math.max(max, e); sum += e; }
  // Any region must equal the same part of the full decode.
  let same = true;
  for (const [x, y, w, h] of [[0, 0, 7, 5], [501, 497, 301, 260], [W - 33, H - 19, 33, 19], [255, 255, 3, 3]]) {
    const r = d.region(x, y, w, h);
    for (let j = 0; j < h && same; j++) for (let k = 0; k < w * 3; k++) if (r[j * w * 3 + k] !== full[((y + j) * W + x) * 3 + k]) { same = false; break; }
  }
  check(max <= tol && same && W === 1200 && H === 900,
    `${name}: ${i.kind}, ${i.compression}, max error ${max.toExponential(1)}, mean ${(sum / ref.length).toExponential(1)}, regions ${same ? 'match' : 'DIFFER'}, ${ms.toFixed(0)} ms`);
}
const fails = (b, re) => { try { open(b); return false; } catch (e) { return re.test(e.message); } };
check(fails(Buffer.from([255, 216, 255, 224, ...Array(20).fill(0)]), /JPEG/), 'JPEG is rejected with an explanation');
check(fails(Buffer.from('\0\0\0\x20ftypheic____________'), /HEIC/), 'HEIC is rejected with an explanation');
check(fails(fs.readFileSync(`${dir}/proraw_ljpeg_p1.dng`).subarray(0, 60000), /end of the file/), 'truncated file is rejected');
for (const p of process.argv.slice(3)) {
  const d = open(fs.readFileSync(p)); console.log(`     ${path.basename(p)} ${d.info}`);
  const i = JSON.parse(d.info); fs.writeFileSync(`${dir}/${path.basename(p)}.out.f32`, Buffer.from(d.region(0, 0, i.width, i.height).buffer));
}
process.exit(bad ? 1 : 0);
