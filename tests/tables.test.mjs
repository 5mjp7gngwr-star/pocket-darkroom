// The prepared tables must be exactly what the engine calibrates by itself.
import fs from 'node:fs';
const web = new URL('../web/', import.meta.url), read = (p) => fs.readFileSync(new URL(p, web));
globalThis.fetch = async (u) => new Response(fs.readFileSync(u));
const { catalogue, tablesFor } = await import(new URL('tables.js', web));
const wasm = await import(new URL('pkg/pd_engine.js', web));
await wasm.default({ module_or_path: read('pkg/pd_engine_bg.wasm') });
const ix = await catalogue();
for (const f of ['filters/neutral_print_filters.json', 'luts/spectral_upsampling/irradiance_xy_tc.npy',
  ...[...Object.keys(ix.films), ...Object.keys(ix.papers)].map((n) => `profiles/${n}.json`)]) wasm.put_file(f, read(`data/${f}`));
const sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'tables').sort()));
let pairs = 0, bad = 0;
for (const f of Object.keys(ix.films)) for (const p of Object.keys(ix.papers)) {
  const { slide } = ix.films[f];
  if (slide && p !== 'kodak_portra_endura') continue; // looked at directly; that paper is seen in the same light
  if (!!ix.films[f].bw !== !!ix.papers[p].bw) continue; // black and white stays apart
  const c = wasm.calibrate(f, p, 0), a = JSON.parse(c.json), t = c.tables, [b, d] = await tablesFor(f, p);
  c.free();
  if (slide) {
    for (const n of ['print_curves', 'print_dyes', 'print_le', 'print_light']) delete a.tables[n];
    for (const n of ['printNorm', 'stocks']) delete a[n];
    Object.assign(a, { glare: null, scan: true });
  }
  const names = Object.keys(a.tables).sort();
  const ok = sorted(a) === sorted(b) && names.join() === Object.keys(b.tables).sort().join() && names.every((n) => {
    const [o, l] = a.tables[n], [q, m] = b.tables[n];
    return l === m && Buffer.from(t.buffer, t.byteOffset + o * 4, l * 4).equals(Buffer.from(d.buffer, q * 4, l * 4));
  });
  pairs++; bad += !ok;
  if (!ok) console.log(`FAIL ${f} on ${p}`);
}
console.log(`${bad ? 'FAIL' : 'ok  '} prepared tables equal on-device calibration, bit for bit: ${pairs - bad} of ${pairs} film and paper pairs, slide and black and white films included`);
process.exit(bad ? 1 : 0);
