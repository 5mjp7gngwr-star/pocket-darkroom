// Film and paper tables, calibrated ahead of time by tools/bake.mjs.
let index, shared;
const films = new Map();

async function get(path) {
  const r = await fetch(new URL(`./data/${path}`, import.meta.url));
  if (!r.ok) throw new Error(`Missing data file ${path} (${r.status})`);
  return r;
}
const floats = async (path) => new Float32Array(await (await get(path)).arrayBuffer());
/** Keep a download so it is shared, but let a failed one be tried again. */
const once = (p, forget) => { p.catch(forget); return p; };

export const catalogue = () => (index ??= once(get('tables.json').then((r) => r.json()), () => { index = null; }));

export function prepare(film) {
  if (!films.has(film)) films.set(film, once(floats(`film/${film}.bin`), () => films.delete(film)));
  shared ??= once(floats('tables.bin'), () => { shared = null; });
  return Promise.all([catalogue(), films.get(film), shared]);
}

/** Give back the memory of a film that was only tried. */
export const forget = (film) => films.delete(film);

/** Same [calibration, tables] pair as the engine's own `calibrate()`. */
export async function tablesFor(film, paper) {
  const [ix, own, all] = await prepare(film);
  const F = ix.films[film], pair = F.slide ? {} : ix.pairs[film][paper]; // slide film uses no paper
  const from = [];
  for (const [n, at] of Object.entries(F.tables)) from.push([n, own, at]);
  for (const [n, at] of Object.entries(ix.tables)) {
    const [a, b, c] = n.split('/');
    if (!b) { if (!F.slide || a !== 'print_le') from.push([a, all, at]); } else if (F.slide) continue;
    else if (!c) { if (a === paper) from.push([b, all, at]); } else if (a === film && b === paper) from.push([c, all, at]);
  }
  const data = new Float32Array(from.reduce((n, [, , at]) => n + at[1], 0)), tables = {};
  let o = 0;
  for (const [n, src, [at, len]] of from) {
    data.set(src.subarray(at, at + len), o);
    tables[n] = [o, len];
    o += len;
  }
  return [{ ...ix.common, ...F.meta, ...(F.slide ? {} : ix.papers[paper].meta), ...pair, tables }, data];
}
