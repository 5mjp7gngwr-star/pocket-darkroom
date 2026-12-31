// "Save with Original": the app's side of running the unmodified Python program.
//
// Holds what the app's controls mean in spektrafilm's own settings, keeps the
// program's files on the device, and runs one photo while telling how long it
// will still take. The program itself is in original/, shared with that page.

import { leash } from './stop.js';

export const LIMIT = 4032 * 3024; // more needs more memory than has been tried on an iPhone
const GRAIN_AREA = 0.2; // spektrafilm's own film_render.grain.particle_area_um2, in square micrometres

/**
 * The app's look in spektrafilm's own settings; tests/match.mjs checks that the
 * results agree. A control at its default changes nothing.
 * `bwArea`: the grain size of a black and white film in the fast engine.
 * `camera`: the camera effects (camera.js) and `crop`, the part of the film's long edge that is left.
 * `notes` tells the user where there is no exact equivalent.
 */
export function originalSettings(look, slide, bwArea, camera, crop = 1) {
  const changes = {}, notes = [];
  if (camera) {
    changes['camera.auto_exposure'] = false; // metered before the effects; the picture comes at that exposure
    if (crop !== 1) changes['camera.film_format_mm'] = 35 * crop; // a cut from the same film, not a smaller film
  }
  if (look.ev) {
    changes['camera.exposure_compensation_ev'] = look.ev;
    // Otherwise the enlarger makes up for it and the print stays as bright as before.
    if (!slide) changes['enlarger.print_exposure_compensation'] = false;
  }
  if (look.halation !== 1) changes['film_render.halation.halation_amount'] = look.halation;
  if (!look.grain) changes['film_render.grain.active'] = false;
  else if (look.grain !== 1) {
    // Noise grows with the square root of the grain size.
    const usual = bwArea ? 3 * bwArea : GRAIN_AREA; // original/bw.py says why three times
    const area = Number((usual * look.grain ** 2).toPrecision(6)), percent = Math.round(look.grain * 100);
    changes['film_render.grain.particle_area_um2'] = area;
    notes.push(`Grain ${percent}% has no exact equivalent: the original has no grain strength setting. It will use its grain size instead, ${Number(area.toPrecision(3))} instead of ${Number(usual.toPrecision(3))} square micrometres, which gives grain about as strong as in the preview.`);
  }
  if (look.grain) notes.push('Original’s grain is the same every time you save, but it won’t match the preview speck for speck.');
  if (camera && (camera.lens !== 'none' || camera.leak)) notes.push('Camera effects are not part of spektrafilm. They change the picture before its unmodified program gets it, exactly as in the preview.');
  if (bwArea) notes.push('Black and white is not part of spektrafilm. Its unmodified program develops this film with this app’s own data.');
  if (!slide) notes.push('Paper glare is random, so it differs a little each time.');
  return { changes, notes };
}

// ---- files ----------------------------------------------------------------------

const STORE = 'pocket-darkroom-original', root = new URL('./', import.meta.url).href; // the store is shared with original/sw.js
let listed;
const list = () => (listed ??= fetch(`${root}original-files.json`).then((r) => { if (!r.ok) throw new Error(`original-files.json: ${r.status}`); return r.json(); }).catch((e) => { listed = null; throw e; }));
const opened = async () => { try { return await caches.open(STORE); } catch { return null; } }; // storage may be refused
const key = (path, hash) => `${root}${path}?sha256=${hash}`;

/** What is still to be downloaded: {files: [[path, hash, size]], bytes, begun}. */
export async function missing() {
  const all = Object.entries(await list()).map(([p, [hash, size]]) => [p, hash, size]);
  const cache = await opened();
  if (!cache) return { files: all, bytes: all.reduce((n, f) => n + f[2], 0), begun: false };
  const has = new Set((await cache.keys()).map((r) => r.url));
  const files = all.filter(([p, hash]) => !has.has(key(p, hash)));
  return { files, bytes: files.reduce((n, f) => n + f[2], 0), begun: has.size > 0 };
}

/** Download what is missing. Each file is checked, so versions cannot be mixed.
 *  False if this browser will not keep them: the program then loads them as it goes. */
export async function fetchFiles(progress = () => {}, signal) {
  const cache = await opened();
  if (!cache || !globalThis.crypto?.subtle) return false;
  const { files, bytes } = await missing();
  let got = 0;
  for (const [path, hash] of files) {
    const r = await fetch(root + path, { cache: 'no-cache', signal });
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    const parts = [];
    for (const reader = r.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      progress(Math.min(1, got / bytes));
    }
    const body = await new Blob(parts).arrayBuffer();
    const is = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!is.startsWith(hash)) throw new Error('A new version of the app is just being published. Reload the page and try again');
    try { await cache.put(key(path, hash), new Response(body, { headers: { 'Content-Type': r.headers.get('Content-Type') ?? 'application/octet-stream' } })); } catch { return false; } // storage full
  }
  if (files.length) {
    const all = await list(), keep = new Set(Object.entries(all).map(([p, [hash]]) => key(p, hash)));
    // Older versions of the same files; the page's own few are left to its worker.
    for (const r of await cache.keys()) if (r.url.startsWith(`${root}original/`) && !keep.has(r.url)) await cache.delete(r);
    (await navigator.serviceWorker?.getRegistration(`${root}original/`))?.update().catch(() => {});
  }
  return true;
}

// ---- time ------------------------------------------------------------------------

// Seconds per megapixel on an iPhone (77 s for 12 MP), until this device has
// been timed. Starting Python does not depend on the photo.
const START = 'Starting Python', RATES = { 'Reading the photo': 0.31, Metering: 0.12, 'Exposing the film': 0.19, Halation: 0.19, 'Developing the film': 0.19,
  Grain: 1.54, Printing: 1.31, Scanning: 2.35, 'Checking the finished file': 0.15 };
const TIMES = 'pocket-darkroom-original-times';
const measured = () => { try { return JSON.parse(localStorage.getItem(TIMES)) ?? {}; } catch { return {}; } };

export class Clock {
  constructor(pixels, look, slide) {
    this.mp = pixels / 1e6;
    const known = measured();
    this.stages = [[START, known[START] ?? 5], ...Object.entries(RATES).map(([n, r]) => [n, (known[n] ?? r) * this.mp])]
      .filter(([n]) => !(n === 'Printing' && slide) && !(n === 'Grain' && !look.grain));
    this.at = 0; this.part = 0; this.spent = 0; this.before = 0; this.expected = 0; this.shown = 0;
    this.took = {};
  }
  get total() { return this.stages.reduce((n, [, s]) => n + s, 0); }
  /** The program says where it is. */
  stage(name, part = 0) {
    const i = this.stages.findIndex(([n]) => n === name);
    if (i < this.at) return;
    if (i > this.at) {
      this.took[this.stages[this.at][0]] = this.spent;
      this.before += this.spent;
      for (; this.at < i; this.at++) this.expected += this.stages[this.at][1];
      this.spent = 0;
    }
    this.part = part;
  }
  /** Time passes. Not while the iPhone had the page paused. */
  tick(seconds) { this.spent += Math.min(seconds, 3); }
  get left() {
    // How this run compares with what was expected, trusting it more as it goes on.
    const trust = this.total * 0.15, pace = (this.before + trust) / (this.expected + trust), want = this.stages[this.at][1] * pace;
    const now = this.part > 0.1 ? this.spent / Math.min(this.part, 1) * (1 - Math.min(this.part, 1)) + want * 0.03 : Math.max(want - this.spent, want * 0.05);
    return now + this.stages.slice(this.at + 1).reduce((n, [, s]) => n + s * pace, 0);
  }
  get done() {
    const all = this.before + this.spent;
    this.shown = Math.max(this.shown, all / (all + this.left)); // never backwards
    return this.shown;
  }
  /** Remember how long it took here, for the next estimate. */
  keep() {
    this.took[this.stages[this.at][0]] = this.spent;
    const known = measured();
    for (const [n, s] of Object.entries(this.took)) known[n] = n === START ? s : s / this.mp;
    try { localStorage.setItem(TIMES, JSON.stringify(known)); } catch { /* storage off */ }
  }
}
export function duration(s) {
  if (s < 8) return 'a few seconds';
  const r = s < 60 ? Math.round(s / 5) * 5 : Math.round(s / 10) * 10;
  return r < 100 ? `about ${r} seconds` : `about ${Math.floor(r / 60)} min${r % 60 ? ` ${r % 60} s` : ''}`;
}

// ---- one run -----------------------------------------------------------------------

/**
 * Develop `file` with the Python program. Resolves to what the worker reports as
 * `done`; rejects with an Error. `watch(clock)` is called about twice a second.
 * `stop()` ends it; it resolves once all memory is given back.
 */
export function run({ file, pixels, look, slide, changes, format, camera }, clock, watch) {
  // Outside original/, so that the app's own offline worker serves it.
  const worker = new Worker(new URL('./original-worker.js', import.meta.url), { type: 'module' });
  const hold = leash(worker);
  let end, ended, lock = null, over = false, broken = false, last = performance.now();
  const awake = async () => {
    if (over || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    try { lock = await navigator.wakeLock.request('screen'); if (over) lock.release(); } catch { lock = null; }
    clock.awake = !!lock;
  };
  const timer = setInterval(() => {
    const now = performance.now();
    if (document.visibilityState === 'visible') clock.tick((now - last) / 1000);
    last = now;
    watch(clock);
  }, 500);
  const stop = () => {
    if (over) return ended;
    over = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', awake); // iOS drops the lock when the page is hidden
    lock?.release();
    end?.[1](new Error('cancelled'));
    return (ended = hold.end(broken ? 0 : undefined));
  };
  document.addEventListener('visibilitychange', awake);
  const result = new Promise((ok, no) => {
    end = [ok, no];
    worker.onerror = (e) => { broken = true; no(new Error(e.message || 'Original could not be loaded. Check the connection and try again.')); };
    worker.onmessage = ({ data }) => {
      if (data.type === 'started') worker.postMessage({ type: 'develop', file, pixels, film: look.film, paper: look.paper, changes, format, camera, ev: look.ev, alive: hold.alive });
      else if (data.type === 'status' && data.stage) { clock.stage(data.stage, data.part); watch(clock); }
      else if (data.type === 'done') { clock.keep(); ok(data); }
      else if (data.type === 'error') no(Object.assign(new Error(data.message), { detail: data.detail, memory: /^Not enough memory/.test(data.message) }));
    };
  }).finally(() => stop()); // the result is ready once the memory is free
  clock.ready = awake();
  worker.postMessage({ type: 'start' });
  return { result, stop };
}
