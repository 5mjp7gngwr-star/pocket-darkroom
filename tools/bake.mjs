// Run the engine's calibration ahead of time for every film and paper, so the
// phone only downloads the result: node tools/bake.mjs   (after tools/build.sh)
//
// The numbers are the ones `calibrate()` gives in the browser, bit for bit;
// tests/tables.test.mjs checks that.
import fs from 'node:fs';
const web = new URL('../web/', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, web));
const wasm = await import(new URL('pkg/pd_engine.js', web));
await wasm.default({ module_or_path: read('pkg/pd_engine_bg.wasm') });

// In the order the app shows them.
const FILMS = ['kodak_portra_400', 'kodak_portra_160', 'kodak_portra_800', 'kodak_portra_800_push1', 'kodak_portra_800_push2',
  'kodak_gold_200', 'kodak_ultramax_400', 'kodak_ektar_100', 'fujifilm_pro_400h', 'fujifilm_c200', 'fujifilm_xtra_400',
  'kodak_vision3_50d', 'kodak_vision3_250d', 'kodak_vision3_200t', 'kodak_vision3_500t', 'kodak_verita_200d'];
// Slide films are looked at directly: no paper, no glare. Kept last so that adding
// one leaves the shared tables of the others as they are.
const SLIDES = ['kodak_ektachrome_100', 'kodak_kodachrome_64', 'fujifilm_velvia_100', 'fujifilm_provia_100f'];
const PAPERS = ['kodak_portra_endura', 'kodak_supra_endura', 'kodak_ultra_endura', 'kodak_endura_premier', 'kodak_ektacolor_edge',
  'fujifilm_crystal_archive_typeii', 'kodak_2383', 'kodak_2393'];
// Black and white film on its own paper, last for the same reason.
const BW = ['kodak_trix400_d76_8min', 'ilford_hp5_plus', 'kodak_t_max_100', 'kodak_double_x_5222', 'agfa_apx_400', 'fujifilm_neopan_100_acros_ii'], BW_PAPER = 'ilford_mgrc_deluxe_grade2';
// What each calibration result depends on; anything unexpected stops the bake.
const FILM = ['tc_lut', 'film_curves', 'film_curves_0', 'film_dyes', 'layer_axis', 'layer_curves'], FILM_META = ['dir', 'grain', 'halation', 'rgbToXyz', 'gray'];
const PAPER = ['print_curves', 'print_dyes', 'view_light'], PAPER_META = ['xyzToRgb', 'glare'];
const PAIR = ['print_light'], PAIR_META = ['printNorm', 'stocks'];

for (const f of ['filters/neutral_print_filters.json', 'luts/spectral_upsampling/irradiance_xy_tc.npy']) wasm.put_file(f, read(`data/${f}`));
const info = {}, grain = {};
for (const n of [...FILMS, ...PAPERS, ...SLIDES, ...BW, BW_PAPER]) {
  const b = read(`data/profiles/${n}.json`);
  const profile = JSON.parse(b);
  info[n] = profile.info;
  grain[n] = profile.pocket_darkroom?.grain_area_um2;
  wasm.put_file(`profiles/${n}.json`, b);
}
class Pack {
  parts = []; at = 0; index = {};
  add(name, a) {
    const old = this.index[name];
    if (old) {
      const b = this.parts[old[2]];
      if (!Buffer.from(a.buffer).equals(Buffer.from(b.buffer))) throw new Error(`${name} varies unexpectedly`);
      return;
    }
    this.index[name] = [this.at, a.length, this.parts.push(a) - 1];
    this.at += a.length;
  }
  save(p) { fs.writeFileSync(new URL(p, web), Buffer.concat(this.parts.map((a) => Buffer.from(a.buffer)))); }
  json() { return Object.fromEntries(Object.entries(this.index).map(([k, v]) => [k, v.slice(0, 2)])); }
}
const same = (o, k, v) => {
  if (k in o && JSON.stringify(o[k]) !== JSON.stringify(v)) throw new Error(`${k} varies unexpectedly`);
  o[k] = v;
};
const shared = new Pack(), out = { license: 'Derived from the spektrafilm profiles by Andrea Volpato, https://github.com/andreavolpato/spektrafilm, licensed CC BY-SA 4.0. Modified, and black and white added from other sources: see CHANGELOG.txt.', common: {}, films: {}, papers: {}, pairs: {} };
fs.mkdirSync(new URL('data/film/', web), { recursive: true });
function negative(f, papers, more = {}) {
  const pack = new Pack(), F = out.films[f] = { name: info[f].name, cine: info[f].use === 'cine', paper: info[f].target_print, ...more, meta: {} };
  out.pairs[f] = {};
  for (const p of papers) {
    const P = out.papers[p] ??= { name: info[p].name, film: info[p].support === 'film', ...(more.bw && { bw: true }), meta: {} };
    const c = wasm.calibrate(f, p, 0), cal = JSON.parse(c.json), t = c.tables;
    c.free();
    const pair = out.pairs[f][p] = {};
    for (const [n, [o, l]] of Object.entries(cal.tables)) {
      const a = t.slice(o, o + l);
      if (FILM.includes(n)) pack.add(n, a);
      else shared.add(PAPER.includes(n) ? `${p}/${n}` : PAIR.includes(n) ? `${f}/${p}/${n}` : n, a);
    }
    delete cal.tables;
    for (const [k, v] of Object.entries(cal)) same(FILM_META.includes(k) || (more.bw && k === 'dirDiffusion') ? F.meta : PAPER_META.includes(k) ? P.meta : PAIR_META.includes(k) ? pair : out.common, k, v);
  }
  pack.save(`data/film/${f}.bin`);
  F.tables = pack.json();
}
for (const f of FILMS) negative(f, PAPERS);
for (const f of SLIDES) {
  // A paper seen in the same light supplies what the scan needs: light and output colours.
  const p = PAPERS.find((n) => info[n].viewing_illuminant === info[f].viewing_illuminant);
  const pack = new Pack(), F = out.films[f] = { name: info[f].name, cine: false, slide: true, paper: null, meta: { glare: null, scan: true } };
  const c = wasm.calibrate(f, p, 0), cal = JSON.parse(c.json), t = c.tables;
  c.free();
  for (const [n, [o, l]] of Object.entries(cal.tables)) {
    const a = t.slice(o, o + l);
    if (FILM.includes(n) || n === 'view_light') pack.add(n, a);
    else if (!PAPER.includes(n) && !PAIR.includes(n) && n !== 'print_le') shared.add(n, a);
  }
  delete cal.tables;
  for (const [k, v] of Object.entries(cal)) {
    if (FILM_META.includes(k) || k === 'xyzToRgb') F.meta[k] = v;
    else if (!PAPER_META.includes(k) && !PAIR_META.includes(k)) same(out.common, k, v);
  }
  pack.save(`data/film/${f}.bin`);
  F.tables = pack.json();
}
for (const f of BW) negative(f, [BW_PAPER], { bw: true, grainArea: grain[f] });
shared.save('data/tables.bin');
out.tables = shared.json();
fs.writeFileSync(new URL('data/tables.json', web), JSON.stringify(out));
console.log(`${FILMS.length} negative and ${SLIDES.length} slide films, ${BW.length} black and white, ${PAPERS.length + 1} papers, shared ${(shared.at * 4 / 1024).toFixed(0)} KB`);
