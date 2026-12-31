import { catalogue } from './tables.js';
import { privateTab } from './private.js';
import * as original from './with-original.js';
import { CAMERA, VIEW, cameraOf, pinhole, withCamera } from './camera.js';
const $ = (id) => document.getElementById(id);

const DEFAULT = { film: 'kodak_portra_400', paper: 'kodak_portra_endura', ev: 0, grain: 1, halation: 1, ...CAMERA };
const percent = (v) => `${Math.round(v * 100)}%`;
const third = (n) => {
  const a = Math.abs(n), s = [Math.floor(a / 3) || '', ['', '⅓', '⅔'][a % 3]].join('') || '0';
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${s} EV`;
};
// Sliders hold whole steps; `to`/`from` convert to what the engine takes.
const SLIDERS = {
  ev: { name: 'Exposure', min: -9, max: 9, step: 1, to: (n) => n / 3, from: (v) => Math.round(v * 3), show: (n) => third(n),
    hint: 'Third-stop steps. 0 is spektrafilm’s own metering.' },
  grain: { name: 'Grain', min: 0, max: 200, step: 5, to: (n) => n / 100, from: (v) => Math.round(v * 100), show: (n) => (n ? `${n}%` : 'Off'),
    hint: '100% matches spektrafilm. Use Actual pixels to judge it.', bw: '100% is Kodak’s published RMS 17. Use Actual pixels to judge it.' },
  halation: { name: 'Halation', min: 0, max: 500, step: 10, to: (n) => n / 100, from: (v) => Math.round(v * 100), show: (n) => (n ? `${n}%` : 'Off'),
    hint: '100% matches spektrafilm. Red glow around bright edges.', bw: 'Soft glow around bright edges.' },
};
const TABS = [['film', 'Film'], ['paper', 'Paper'], ...Object.entries(SLIDERS).map(([k, s]) => [k, s.name]), ['camera', 'Camera'], ['presets', 'Presets']];

let worker, file = null, info = null, look = { ...DEFAULT }, tab = 'film';
let normal = null, holding = false, retried = false, result = null, saving = false, shown = '';

// ---- worker ---------------------------------------------------------------

function spawn() {
  worker?.terminate();
  worker = new Worker('./app-worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => on[data.type]?.(data);
  worker.onerror = (e) => on.error({ message: e.message || 'The app could not start. Check the connection and reload.', fatal: false });
  worker.postMessage({ type: 'prepare', film: look.film });
}
const ask = () => { if (info) worker.postMessage({ type: 'look', look: { ...look } }); };
let memory = null;

const on = {
  ready() { offline(); },
  progress(d) {
    if (saving) { $('sheet-bar').hidden = false; $('sheet-bar').value = d.value; } else note(d.text, { bar: d.value });
  },
  opened(d) {
    info = { ...d.info, full: [d.width, d.height] };
    cut();
    normal?.before?.close(); normal?.image?.close();
    normal = { before: d.before };
    dropSharp(true);
    if (!reopening) view.fit = true;
    reopening = false;
    document.body.classList.remove('empty');
    for (const id of ['controls', 'compare', 'save', 'zoom', 'photo', 'recipe']) $(id).hidden = false;
    $('welcome').hidden = true;
    note('Developing…');
    describe();
    refresh();
    setView(view.fit ? 0 : view.s, view.x, view.y);
    ask();
  },
  preview(d) {
    if (!normal) { d.image.close(); return; }
    normal.image?.close();
    normal.image = d.image;
    normal.square = d.look.square;
    shown = JSON.stringify(d.look);
    if (!coarse()) retried = false; // else only once the sharp part has worked too
    note('');
    dropSharp();
    draw();
    sharpenSoon();
  },
  tile(d) {
    const l = d.id !== viewId ? null : d.before ? plainLayer : layers.at(-1);
    l?.canvas.getContext('2d').drawImage(d.image, d.x, d.y);
    d.image.close();
    if (l) draw();
  },
  sharp(d) {
    if (d.id !== viewId) return;
    if (d.before) plainLayer.done = true;
    else {
      layers.at(-1).done = true;
      for (const l of layers.splice(0, layers.length - 1)) l.canvas.width = 0;
      retried = false;
    }
    draw();
  },
  memory(d) { memory = d; describe(); },
  tried(d) { tried(d); },
  saved(d) {
    marker(null);
    saving = false;
    offer(d.file, d.format, d.look);
  },
  cancelled() { marker(null); },
  error(d) {
    marker(null);
    stopTrying();
    const was = saving;
    saving = false;
    if ($('sheet').open && was) $('sheet').close();
    if (d.fatal) {
      spawn();
      // iOS takes the GPU away from apps in the background: pick up once.
      if (info && file && !retried) { retried = true; note('Restarting the engine…'); reopen(); return; }
    }
    if (!info) empty();
    else sharpenSoon();
    note(`${was ? 'Saving failed: ' : ''}${d.message}`, { bad: true, act: ['Copy details', () => navigator.clipboard.writeText(`${d.message}\n${d.stack}\n${navigator.userAgent}`)] });
  },
};

/** The finished file is ready: iOS needs another tap for the share sheet. */
function offer(blob, type, l, by = '', size = upright(), more = '') {
  const ext = type === 'tiff' ? 'tif' : 'jpg';
  result = new File([blob], `${filmName(l.film)}${by} ${stamp()}.${ext}`.replace(/[^\w. ()-]/g, ''), { type: blob.type });
  const can = navigator.canShare?.({ files: [result] });
  $('sheet-title').textContent = 'Ready';
  $('sheet-text').textContent = `${size.join(' × ')} pixels, ${(result.size / 1e6).toFixed(1)} MB.${more}${can && ext === 'jpg' ? ' In the share sheet, choose Save Image.' : ''}`;
  $('sheet-bar').hidden = true;
  $('share').hidden = !can;
  $('download').hidden = can;
  if (!can) Object.assign($('download'), { href: link(result), download: result.name });
  $('close').textContent = 'Done';
}

function empty() {
  document.body.classList.add('empty');
  for (const id of ['controls', 'compare', 'save', 'match', 'zoom', 'photo', 'recipe']) $(id).hidden = true;
  $('welcome').hidden = false;
}
let reopening = false;
function reopen() { reopening = true; shown = ''; worker.postMessage({ type: 'open', file }); }

// ---- messages ---------------------------------------------------------------

function note(text, { bar, bad = false, act } = {}) {
  $('note').hidden = !text;
  $('note').classList.toggle('bad', bad);
  $('note-text').textContent = text;
  $('bar').hidden = bar === undefined;
  if (bar !== undefined) $('bar').value = bar;
  $('note-act').hidden = !act;
  if (act) { $('note-act').textContent = act[0]; $('note-act').onclick = act[1]; }
  if (!text && update) offerUpdate();
}
/** If iOS kills the app while saving, nothing can be shown: say it next time. */
const marker = (v) => { try { v ? localStorage.setItem('pocket-darkroom-saving', v) : localStorage.removeItem('pocket-darkroom-saving'); } catch { /* storage off */ } };

// ---- the photo on screen ----------------------------------------------------------
//
// One canvas covers the stage. `view` says how big the photo is and which spot
// is in the middle; the preview, the sharp tiles and the "before" picture are
// all drawn through it, so none of them can move on its own.
// Coordinates: "photo" is the upright picture, "stored" is the raw file's own
// orientation, "screen" is in physical pixels of the stage.

const PREVIEW = 1440;
const TURN = { 1: [1, 0, 0, 1], 2: [-1, 0, 0, 1], 3: [-1, 0, 0, -1], 4: [1, 0, 0, -1], 5: [0, 1, 1, 0], 6: [0, 1, -1, 0], 7: [0, -1, -1, 0], 8: [0, -1, 1, 0] };
const turn = () => TURN[info.orientation] ?? TURN[1];
const upright = () => ((info.orientation ?? 1) > 4 ? [info.height, info.width] : [info.width, info.height]);
/** The middle square of the photo, or all of it: x, y, width, height of the stored picture. */
const part = (square) => { const [w, h] = info.full, m = Math.min(w, h); return square ? [Math.floor((w - m) / 2), Math.floor((h - m) / 2), m, m] : [0, 0, w, h]; };
/** From here on, "stored" and `info.width` mean the picture after the crop. */
const cut = () => { [, , info.width, info.height] = part(look.square); };
const view = { fit: true, s: 1, x: 0, y: 0 }; // s: screen pixels per photo pixel; x, y: photo point in the middle
let screen = [1, 1], layers = [], plainLayer = null, viewId = 0, sharpenAt = 0, frame = 0, moving = 0;

const fitScale = () => { const [w, h] = upright(); return Math.min(screen[0] / w, screen[1] / h); };
const maxScale = () => Math.max(4, fitScale());

function setView(s, x, y) {
  const [w, h] = upright(), low = fitScale(), was = view.s;
  view.fit = s <= low * 1.001;
  view.s = view.fit ? low : Math.min(s, maxScale());
  // Never past an edge; a side that is smaller than the screen stays centred.
  const hold = (v, n, room) => { const half = room / 2 / view.s; return half * 2 >= n ? n / 2 : Math.min(n - half, Math.max(half, v)); };
  view.x = hold(x, w, screen[0]);
  view.y = hold(y, h, screen[1]);
  $('zoom').setAttribute('aria-pressed', String(!view.fit && Math.abs(view.s - 1) < 1e-3));
  if (Math.abs(view.s / was - 1) > 1e-3) showLevel();
  draw();
  sharpenSoon();
}
const toPhoto = (px, py) => [view.x + (px - screen[0] / 2) / view.s, view.y + (py - screen[1] / 2) / view.s];
/** Scale to `s` while photo point `p` stays under screen point `at`. */
const zoomAbout = (s, p, at) => {
  const k = Math.min(maxScale(), Math.max(fitScale(), s));
  setView(k, p[0] - (at[0] - screen[0] / 2) / k, p[1] - (at[1] - screen[1] / 2) / k);
};
function glide(s, at) {
  cancelAnimationFrame(moving);
  const p = toPhoto(...at), from = view.s, t0 = performance.now(), time = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180;
  const step = (t) => {
    const k = time ? Math.min(1, Math.max(0, t - t0) / time) : 1;
    zoomAbout(k === 1 ? s : from * (s / from) ** (k * (2 - k)), p, at);
    moving = k < 1 ? requestAnimationFrame(step) : 0;
  };
  step(t0);
}

let levelTimer = 0;
function showLevel() {
  $('level').textContent = view.fit ? 'Fit' : `${Math.round(view.s * 100)}%`;
  $('level').classList.add('on');
  clearTimeout(levelTimer);
  levelTimer = setTimeout(() => $('level').classList.remove('on'), 900);
}

/** Canvas transform from stored pixels to the screen. */
function matrix() {
  const [a, b, c, d] = turn(), { s } = view, [w, h] = upright(), W = info.width / 2, H = info.height / 2;
  let e = screen[0] / 2 + s * (w / 2 - view.x - a * W - c * H), f = screen[1] / 2 + s * (h / 2 - view.y - b * W - d * H);
  if (Number.isInteger(s)) { e = Math.round(e); f = Math.round(f); } // photo pixels exactly on screen pixels
  return [a * s, b * s, c * s, d * s, e, f];
}
/** The visible part of the stored picture. */
function visible() {
  const [a, b, c, d, e, f] = matrix(), k = view.s ** 2;
  const back = (x, y) => [(a * (x - e) + b * (y - f)) / k, (c * (x - e) + d * (y - f)) / k];
  const p = back(0, 0), q = back(...screen), lim = (v, n) => Math.min(n, Math.max(0, v));
  const x = [p[0], q[0]].map((v) => lim(v, info.width)).sort((m, n) => m - n), y = [p[1], q[1]].map((v) => lim(v, info.height)).sort((m, n) => m - n);
  const x0 = Math.floor(x[0] / 32) * 32, y0 = Math.floor(y[0] / 32) * 32; // the engine's tile grid
  return { x: x0, y: y0, w: Math.min(info.width, Math.ceil(x[1])) - x0, h: Math.min(info.height, Math.ceil(y[1])) - y0 };
}

function draw() { frame ||= requestAnimationFrame(paint); }
function paint() {
  cancelAnimationFrame(frame);
  frame = 0;
  $('tag').hidden = !holding;
  const c = $('photo'), g = c.getContext('2d', { alpha: false });
  if (c.width !== screen[0] || c.height !== screen[1]) { [c.width, c.height] = screen; }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#111';
  g.fillRect(0, 0, c.width, c.height);
  const base = normal && (holding ? normal.before : normal.image ?? normal.before), square = base === normal?.image && normal.square;
  if (!base || !info) return;
  g.setTransform(...matrix());
  g.imageSmoothingQuality = 'high';
  const pixels = view.s === 1 || view.s >= 2; // from 200% on, show the pixels as they are
  const now = part(look.square), [x, y, w, h] = part(square); // what is wanted, and what the picture shows
  g.imageSmoothingEnabled = !(pixels && base.width === w);
  if (w !== info.width || h !== info.height) {
    g.save();
    g.beginPath(); g.rect(0, 0, info.width, info.height); g.clip();
    g.drawImage(base, x - now[0], y - now[1], w, h);
    g.restore();
  } else g.drawImage(base, 0, 0, info.width, info.height);
  g.imageSmoothingEnabled = !pixels;
  for (const l of holding ? [plainLayer] : layers) if (l) g.drawImage(l.canvas, l.box.x, l.box.y, l.box.w, l.box.h);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wanted = () => {
  const box = visible(), k = Math.min(1, view.s);
  return { box, size: [Math.max(1, Math.round(box.w * k)), Math.max(1, Math.round(box.h * k))] };
};
/** Is the preview too coarse for this zoom? (Small photos are previewed in full.) */
const coarse = () => !view.fit && Math.max(info.width, info.height) > PREVIEW;
const isSharp = (l, w) => !!l?.done && same(l.box, w.box) && same(l.size, w.size);
const settled = () => {
  if (!info || shown !== JSON.stringify(look) || moving || touches.size) return false;
  if (!coarse()) return true;
  const w = wanted();
  return isSharp(layers.at(-1), w) && isSharp(plainLayer, w);
};
function sharpenSoon() {
  clearTimeout(sharpenAt);
  if (!info) return;
  if (coarse()) { sharpenAt = setTimeout(sharpen, 160); return; }
  if (!layers.length && !plainLayer) return;
  viewId++; // back at the whole photo: stop sharpening and free the memory
  dropSharp(true);
  worker.postMessage({ type: 'whole' });
}
function sharpen() {
  if (!info || saving || touches.size || moving) return;
  if (shown !== JSON.stringify(look)) return; // the preview comes first and calls again
  const w = wanted(), last = layers.at(-1);
  if (last && same(last.box, w.box) && same(last.size, w.size) && isSharp(plainLayer, w)) return;
  const make = () => { const canvas = document.createElement('canvas'); [canvas.width, canvas.height] = w.size; return { ...w, id: viewId, canvas, done: false }; };
  viewId++;
  // The previous sharp part stays underneath until the new one is complete.
  layers = [...layers.filter((l) => l.done).slice(-1), make()];
  const before = !isSharp(plainLayer, w);
  if (before) plainLayer = make();
  worker.postMessage({ type: 'view', id: viewId, look: { ...look }, before, ...w });
}
function dropSharp(all) {
  for (const l of layers) l.canvas.width = 0; // hands the memory back at once
  layers = [];
  if (all && plainLayer) { plainLayer.canvas.width = 0; plainLayer = null; }
}

new ResizeObserver(() => {
  const b = $('stage').getBoundingClientRect(), r = devicePixelRatio;
  screen = [Math.max(1, Math.round(b.width * r)), Math.max(1, Math.round(b.height * r))];
  if (info) { setView(view.fit ? 0 : view.s, view.x, view.y); paint(); }
}).observe($('stage'));

$('zoom').onclick = () => glide($('zoom').getAttribute('aria-pressed') === 'true' ? fitScale() : 1, [screen[0] / 2, screen[1] / 2]);

// ---- fingers --------------------------------------------------------------------

const touches = new Map();
let grip = null, tap = null, lastTap = null;
const spot = (e) => { const b = $('stage').getBoundingClientRect(), r = devicePixelRatio; return [(e.clientX - b.left) * r, (e.clientY - b.top) * r]; };
/** Remember which photo point the fingers hold, whenever their number changes. */
function regrip() {
  const p = [...touches.values()].slice(0, 2);
  if (!p.length) { grip = null; return; }
  const mid = p.length > 1 ? [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2] : p[0];
  grip = { photo: toPhoto(...mid), s: view.s, d: p.length > 1 ? Math.max(1, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1])) : 0 };
}
$('stage').onpointerdown = (e) => {
  if (!info || e.target.closest('#note') || e.button) return;
  cancelAnimationFrame(moving);
  moving = 0;
  $('stage').setPointerCapture(e.pointerId);
  touches.set(e.pointerId, spot(e));
  tap = touches.size === 1 ? { at: spot(e), t: e.timeStamp } : null;
  regrip();
};
$('stage').onpointermove = (e) => {
  if (!touches.has(e.pointerId) || !info) return;
  touches.set(e.pointerId, spot(e));
  const r = devicePixelRatio;
  if (tap) {
    if (Math.hypot(spot(e)[0] - tap.at[0], spot(e)[1] - tap.at[1]) < 8 * r) return;
    tap = null;
    regrip(); // no jump by the distance it took to notice
  }
  const p = [...touches.values()].slice(0, 2);
  if (grip.d && p.length > 1) zoomAbout(grip.s * Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) / grip.d, grip.photo, [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]);
  else zoomAbout(view.s, grip.photo, p[0]);
};
$('stage').onpointerup = $('stage').onpointercancel = (e) => {
  if (!touches.delete(e.pointerId)) return;
  regrip();
  if (!touches.size) sharpenSoon();
  if (!tap || e.type === 'pointercancel' || e.timeStamp - tap.t > 350) { lastTap = null; return; }
  const { at } = tap, near = lastTap && e.timeStamp - lastTap.t < 350 && Math.hypot(at[0] - lastTap.at[0], at[1] - lastTap.at[1]) < 40 * devicePixelRatio;
  tap = null;
  if (near) { lastTap = null; glide(view.fit ? Math.max(1, fitScale() * 1.01) : fitScale(), at); } else lastTap = { at, t: e.timeStamp };
};
// Safari ignores maximum-scale; these keep the page itself from zooming.
for (const n of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(n, (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
document.addEventListener('dblclick', (e) => { if (!e.target.closest('input')) e.preventDefault(); });

// Hold to compare.
const hold = (v) => { if (holding !== v) { holding = v; $('compare').classList.toggle('held', v); draw(); } };
$('compare').onpointerdown = (e) => { $('compare').setPointerCapture(e.pointerId); hold(true); };
$('compare').onpointerup = $('compare').onpointercancel = () => hold(false);
// iOS shows its text magnifier on a long press even where text cannot be
// selected, unless the touch is claimed. Pointer events still arrive.
$('compare').addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
$('compare').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') hold(true); };
$('compare').onkeyup = $('compare').onblur = () => hold(false);
document.addEventListener('contextmenu', (e) => { if (!e.target.closest('a')) e.preventDefault(); });

// ---- controls -----------------------------------------------------------------

const stocks = await catalogue().catch((e) => { note(`${e.message}. Reload to try again.`, { bad: true }); throw e; });
const short = (n) => n.replace(/^(Kodak Professional|Kodak|Fujifilm|Ilford|Agfa) /, '').replace('Vision ', '').replace(' (Push 1)', ' +1').replace(' (Push 2)', ' +2');
const filmName = (f) => short(stocks.films[f].name);
const paperName = (p) => short(stocks.papers[p].name);
const isSlide = (l = look) => !!stocks.films[l.film].slide;
const isBW = (l = look) => !!stocks.films[l.film].bw;
/** Black and white film goes on black and white paper, colour on colour. */
const fits = (paper, film) => !!stocks.papers[paper].bw === !!stocks.films[film].bw;
/** The film, and the paper unless it is slide film, which is looked at directly. */
const stockNames = (l = look, join = ' on ') => (isSlide(l) ? `${filmName(l.film)}${join === ' on ' ? ' slide' : ' · Slide'}` : `${filmName(l.film)}${join}${paperName(l.paper)}`);
const maker = (n) => n.split(' ')[0];

function strip(id, list, detailText) {
  $(id).replaceChildren(...Object.entries(list).map(([k, v]) => {
    const b = document.createElement('button'), s = document.createElement('small');
    b.dataset.value = k;
    b.setAttribute('role', 'radio');
    s.textContent = detailText(v, k);
    b.append(short(v.name), s);
    b.onclick = () => { change({ [id]: k }); b.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' }); };
    return b;
  }));
}
/** Black and white films that need a word of their own: under the name, and on the grain slider. */
const OWN = {
  ilford_hp5_plus: { grain: 'Grain and sharpness are estimates. Ilford doesn’t publish them.' },
  kodak_t_max_100: { label: 'curve estimated', grain: '100% is Kodak’s published RMS 8. Use Actual pixels to judge it.' },
  kodak_double_x_5222: { grain: '100% is Kodak’s published RMS 14. Use Actual pixels to judge it.' },
  agfa_apx_400: { label: 'developer assumed', grain: '100% is Agfa’s published RMS 14. Use Actual pixels to judge it.' },
  fujifilm_neopan_100_acros_ii: { label: 'sharpness estimated', grain: '100% is Fujifilm’s published RMS 7. Use Actual pixels to judge it.' },
};
const about = (f, k) => `${maker(f.name)}${f.slide ? ' slide' : ''}${f.bw ? ' black and white' : ''}${f.cine ? ' cinema' : ''}${/Push/.test(f.name) ? ' pushed' : ''}${OWN[k]?.label ? ` · ${OWN[k].label}` : ''}`;
strip('film', stocks.films, about);
strip('paper', stocks.papers, (p) => `${maker(p.name)}${p.film ? ' cinema print' : ''}${p.bw ? ' grade 2' : ''}`);
$('tabs').replaceChildren(...TABS.map(([k, name]) => {
  const b = document.createElement('button');
  b.textContent = name;
  b.dataset.tab = k;
  b.setAttribute('role', 'tab');
  b.onclick = () => { tab = k; refresh(); if (k !== 'camera') $(k)?.querySelector('[aria-checked=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' }); };
  return b;
}));

// Every hint is laid out all the time, one over the other: the longest decides
// the height, so the photo above keeps its size whichever slider is open.
$('hint').replaceChildren(...Object.entries(SLIDERS).map(([k, s]) => { const h = document.createElement('span'); h.dataset.tab = k; h.textContent = s.hint; return h; }),
  ...Object.entries(SLIDERS).filter(([, s]) => s.bw).map(([k, s]) => { const h = document.createElement('span'); h.dataset.tab = `${k} bw`; h.textContent = s.bw; return h; }),
  ...Object.entries(OWN).map(([k, o]) => { const h = document.createElement('span'); h.dataset.tab = `grain ${k}`; h.textContent = o.grain; return h; }));

const matches = () => !isBW() && look.lens === 'none' && !look.leak && ['ev', 'grain', 'halation'].every((k) => look[k] === DEFAULT[k]);
function refresh() {
  for (const b of $('tabs').children) b.setAttribute('aria-selected', b.dataset.tab === tab);
  for (const id of ['film', 'paper', 'camera', 'presets']) $(id).classList.toggle('off', tab !== id || (id === 'paper' && isSlide()));
  for (const id of ['film', 'paper']) for (const b of $(id).querySelectorAll('[data-value]')) b.setAttribute('aria-checked', b.dataset.value === look[id]);
  // The paper made for this film comes first, the rest keep their order.
  const order = Object.keys(stocks.papers), best = stocks.films[look.film].paper;
  if (best) order.unshift(...order.splice(order.indexOf(best), 1));
  $('no-paper').classList.toggle('off', tab !== 'paper' || !!best);
  if (best && $('paper').firstChild.dataset.value !== best) $('paper').append(...order.map((k) => $('paper').querySelector(`[data-value=${k}]`)));
  for (const b of $('paper').children) {
    const p = stocks.papers[b.dataset.value];
    b.hidden = !fits(b.dataset.value, look.film);
    b.lastChild.textContent = `${maker(p.name)}${p.film ? ' cinema print' : ''}${p.bw ? ' grade 2' : ''}${b.dataset.value === best && !p.bw ? ' · suggested' : ''}`;
  }
  const s = SLIDERS[tab];
  $('slide').classList.toggle('off', !s);
  if (s) {
    const n = s.from(look[tab]);
    Object.assign($('range'), { min: s.min, max: s.max, step: s.step });
    $('range').value = n;
    $('range').setAttribute('aria-label', s.name);
    $('range').setAttribute('aria-valuetext', s.show(n));
    $('value').textContent = s.show(n);
    const hint = tab === 'grain' && OWN[look.film] ? $('hint').querySelector(`[data-tab='grain ${look.film}']`) : isBW() && s.bw ? $('hint').querySelector(`[data-tab='${tab} bw']`) : $('hint').querySelector(`[data-tab=${tab}]`);
    for (const h of $('hint').children) h.classList.toggle('off', h !== hint);
    $('reset').style.visibility = look[tab] === DEFAULT[tab] ? 'hidden' : '';
  }
  drawCamera();
  $('match').hidden = !info || !matches();
  $('recipe').textContent = `${stockNames(look, ' · ')} · ${third(Math.round(look.ev * 3))}`;
  drawPresets();
}
let colourPaper = DEFAULT.paper; // to go back to after black and white
function change(c) {
  if (!isBW()) colourPaper = look.paper;
  Object.assign(look, c);
  if (!fits(look.paper, look.film)) look.paper = isBW() ? stocks.films[look.film].paper : colourPaper;
  viewId++; // whatever is still arriving belongs to the old settings
  if (info && !same(part(look.square).slice(2), [info.width, info.height])) reframe();
  refresh();
  ask();
}
/** The crop was switched: the photo stays where it is on screen. */
function reframe() {
  const [w, h] = upright();
  cut();
  const [W, H] = upright();
  dropSharp(true);
  setView(view.fit ? 0 : view.s, view.x + (W - w) / 2, view.y + (H - h) / 2);
}
$('range').oninput = () => {
  const v = SLIDERS[tab].to(Number($('range').value));
  if (v !== look[tab]) change({ [tab]: v });
};
$('reset').onclick = () => change({ [tab]: DEFAULT[tab] });

// ---- camera effects ---------------------------------------------------------------
//
// What each one does to the light is in engine/camera; here are only the controls.
// A camera has one lens, so the pinholes and the toy lens exclude each other.

const EFFECTS = {
  pinhole: { name: 'Pinhole', small: 'Ideal hole', on: (l) => l.lens === 'pinhole', set: { lens: 'pinhole' }, off: { lens: 'none' } },
  'pinhole-soft': { name: 'Large pinhole', small: 'Twice as wide, softer', on: (l) => l.lens === 'pinhole-soft', set: { lens: 'pinhole-soft' }, off: { lens: 'none' } },
  toy: { name: 'Toy lens', small: 'Sharp middle, soft edges', on: (l) => l.lens === 'toy', set: { lens: 'toy' }, off: { lens: 'none' }, value: 'toy' },
  leak: { name: 'Light leak', small: 'Warm light from the edges', on: (l) => l.leak > 0, set: { leak: 0.5 }, off: { leak: 0 }, value: 'leak' },
  square: { name: 'Square', small: 'Crop to 1:1', on: (l) => l.square, set: { square: true }, off: { square: false } },
};
let effect = null; // the one whose slider or words are shown
const cameraNames = (l) => [l.lens === 'pinhole' && 'pinhole', l.lens === 'pinhole-soft' && 'large pinhole', l.lens === 'toy' && `toy lens ${percent(l.toy)}`, l.leak > 0 && `light leak ${percent(l.leak)}`, l.square && 'square'].filter(Boolean);
$('effects').replaceChildren(...Object.entries(EFFECTS).map(([k, e]) => {
  const b = document.createElement('button'), s = document.createElement('small');
  b.dataset.effect = k;
  s.textContent = e.small;
  b.append(e.name, s);
  b.onclick = () => {
    // The first tap switches it on, or shows its slider; the next one switches it off.
    const on = e.on(look), open = !on || (e.value && effect !== k);
    effect = open ? k : null;
    if (!on) change(e.set); else if (!open) change(e.off); else drawCamera();
    b.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  };
  return b;
}));
function drawCamera() {
  for (const b of $('effects').children) b.setAttribute('aria-pressed', String(EFFECTS[b.dataset.effect].on(look)));
  $('tabs').querySelector('[data-tab=camera]').classList.toggle('used', !!cameraOf(look));
  if (!effect || !EFFECTS[effect].on(look)) effect = Object.keys(EFFECTS).find((k) => EFFECTS[k].on(look)) ?? null;
  const e = EFFECTS[effect], n = e?.value && Math.round(look[e.value] * 100);
  $('strength-row').classList.toggle('off', !e?.value);
  $('camera-text').classList.toggle('off', !!e?.value);
  $('shuffle').hidden = effect !== 'leak';
  if (e?.value) {
    $('strength').value = n;
    $('strength').setAttribute('aria-label', `${e.name} strength`);
    $('strength').setAttribute('aria-valuetext', `${n}%`);
    $('strength-value').textContent = `${n}%`;
  }
  let text = 'All off.';
  if (effect === 'square') text = 'The middle of the photo. Grain keeps its size.';
  else if (e && !e.value) {
    const p = pinhole(look, info ?? { full: [4, 3] });
    text = `${p.d.toFixed(2)} mm hole, f/${Math.round(p.stop)}. ${info?.focal35 ? `The photo’s view, ${Math.round(info.focal35)} mm.` : `View taken as ${VIEW} mm: the photo doesn’t say.`}`;
  }
  $('camera-text').textContent = text;
}
$('strength').oninput = () => {
  const k = EFFECTS[effect]?.value, v = Number($('strength').value) / 100;
  if (k && v !== look[k]) change({ [k]: v });
};
$('shuffle').onclick = () => change({ seed: 1 + Math.floor(Math.random() * 999999) });

// ---- film browser -------------------------------------------------------------------

const STARS = 'pocket-darkroom-favorites';
let stars = [];
try { stars = JSON.parse(localStorage.getItem(STARS) ?? '[]').filter((f) => stocks.films[f]); } catch { /* storage off or damaged */ }
const GROUPS = [['Favorites', (f, k) => stars.includes(k)], ['Color', (f) => !f.cine && !f.slide && !f.bw], ['Cinema', (f) => f.cine && !f.bw], ['Slide', (f) => f.slide], ['Black and white', (f) => f.bw]];
/** Films by group, each in the first one that it fits. */
function grouped() {
  const left = Object.entries(stocks.films);
  return GROUPS.map(([name, test]) => [name, left.filter(([k, f]) => test(f, k) && (name === 'Favorites' || !stars.includes(k))).map(([k]) => k)]).filter(([, l]) => l.length);
}
/** The row of films below the photo: favorites first, then as always. */
function drawRow() {
  const at = $('film').scrollLeft, title = $('bw-title') ?? Object.assign(document.createElement('p'), { id: 'bw-title', textContent: 'Black and white (not part of spektrafilm)' });
  const all = Object.keys(stocks.films), order = [...all.filter((k) => stars.includes(k)), ...all.filter((k) => !stars.includes(k))];
  $('film').append(...order.map((k) => $('film').querySelector(`[data-value=${k}]`)));
  for (const b of $('film').querySelectorAll('[data-value]')) b.classList.toggle('star', stars.includes(b.dataset.value));
  const first = order.find((k) => stocks.films[k].bw && !stars.includes(k));
  if (first) $('film').querySelector(`[data-value=${first}]`).before(title); else title.remove();
  $('film').scrollLeft = at;
}
{
  const b = document.createElement('button');
  b.id = 'browse';
  b.append('All', Object.assign(document.createElement('small'), { textContent: 'films' }));
  b.onclick = () => { drawBrowser(); $('browser').showModal(); $('films').querySelector('[aria-checked=true]')?.scrollIntoView({ block: 'center' }); };
  $('film').prepend(b);
}
drawRow();

/** The paper this film would get if it were chosen now. */
const paperFor = (film) => (fits(look.paper, film) ? look.paper : stocks.films[film].bw ? stocks.films[film].paper : colourPaper);
const lightKey = () => JSON.stringify([look.ev, look.grain, look.halation, isBW() ? colourPaper : look.paper, cameraOf(look)]);
const tries = { id: 0, key: '', done: new Map(), left: 0, all: 0 };
function dropTries() {
  stopTrying();
  for (const c of tries.done.values()) c.width = 0; // hands the memory back at once
  tries.done.clear();
}
function stopTrying() {
  if (tries.left) worker.postMessage({ type: 'try', films: [] });
  tries.id++;
  tries.left = 0;
  if ($('browser').open) drawTrying();
}
function drawTrying() {
  const missing = Object.keys(stocks.films).length - tries.done.size;
  $('try').hidden = !missing && !tries.left;
  $('try').textContent = tries.left ? 'Stop' : tries.done.size ? `Try the other ${missing} films` : 'Try all films';
  $('try').classList.toggle('main', !tries.left);
  $('try-bar').hidden = !tries.left;
  $('try-bar').value = tries.all ? 1 - tries.left / tries.all : 0;
  $('try-text').textContent = tries.left ? `Developing your photo: ${tries.all - tries.left} of ${tries.all}` : tries.done.size ? 'Your photo with the settings you have now. Tap a film to use it.' : 'Shows your photo in every film, with the settings you have now.';
}
function tried({ id, film, image, memory: m }) {
  if (id !== tries.id) { image.close(); return; }
  memory = m;
  const [a, b, c, d] = turn(), side = (info.orientation ?? 1) > 4, canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = side ? [image.height, image.width] : [image.width, image.height];
  const g = canvas.getContext('2d', { alpha: false });
  g.setTransform(a, b, c, d, canvas.width / 2, canvas.height / 2);
  g.drawImage(image, -image.width / 2, -image.height / 2);
  image.close();
  tries.done.set(film, canvas);
  tries.left--;
  $('films').querySelector(`[data-value=${film}]`)?.prepend(canvas);
  drawTrying();
}
$('try').onclick = () => {
  if (tries.left) { stopTrying(); return; }
  const films = grouped().flatMap(([, l]) => l).filter((k) => !tries.done.has(k)).map((k) => [k, paperFor(k)]);
  tries.id++;
  tries.all = tries.left = films.length;
  worker.postMessage({ type: 'try', id: tries.id, look: { ...look }, films });
  drawTrying();
};
function drawBrowser() {
  if (tries.key !== lightKey()) { dropTries(); tries.key = lightKey(); }
  $('films').replaceChildren(...grouped().flatMap(([name, films]) => {
    const h = document.createElement('h3'), grid = document.createElement('div');
    h.textContent = name;
    if (name === 'Black and white') h.append(Object.assign(document.createElement('small'), { textContent: ' not part of spektrafilm' }));
    grid.className = 'grid';
    grid.dataset.group = name;
    grid.append(...films.map((k) => {
      const f = stocks.films[k], card = document.createElement('div'), b = document.createElement('button'), star = document.createElement('button'), on = stars.includes(k);
      card.className = 'card';
      b.dataset.value = k;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(k === look.film));
      b.append(...(tries.done.has(k) ? [tries.done.get(k)] : []), Object.assign(document.createElement('span'), { textContent: short(f.name) }), Object.assign(document.createElement('small'), { textContent: name === 'Favorites' || OWN[k]?.label || /Push/.test(f.name) ? about(f, k) : maker(f.name) }));
      b.onclick = () => {
        $('browser').close();
        if (k !== look.film) change({ film: k });
        $('film').querySelector(`[data-value=${k}]`).scrollIntoView({ inline: 'center', block: 'nearest' });
      };
      star.className = 'quiet';
      star.textContent = on ? '★' : '☆';
      star.setAttribute('aria-pressed', String(on));
      star.setAttribute('aria-label', `Favorite: ${short(f.name)}`);
      star.onclick = () => {
        // The film moves to another group; what the thumb is on stays where it is.
        const top = $('films').scrollTop, was = $('films').scrollHeight;
        stars = on ? stars.filter((s) => s !== k) : [...stars, k];
        try { localStorage.setItem(STARS, JSON.stringify(stars)); } catch { /* storage off: until the app is closed */ }
        drawRow();
        drawBrowser();
        if (name !== 'Favorites') $('films').scrollTop = top + $('films').scrollHeight - was;
      };
      card.append(b, star);
      return card;
    }));
    return [h, grid];
  }));
  drawTrying();
}
$('browser').onclose = stopTrying; // what is done is kept until the settings or the photo change
$('browser-close').onclick = () => $('browser').close();

// ---- presets ------------------------------------------------------------------------

const KEEP = 'pocket-darkroom-presets', PARTS = ['film', 'paper', 'ev', 'grain', 'halation', ...Object.keys(CAMERA)];
let presets = [];
try {
  // Skip anything this version does not know, rather than fail on it.
  presets = JSON.parse(localStorage.getItem(KEEP) ?? '[]').filter((p) => p?.name && stocks.films[p.look?.film] && stocks.papers[p.look.paper] && fits(p.look.paper, p.look.film) && ['ev', 'grain', 'halation'].every((k) => Number.isFinite(p.look[k])))
    .map((p) => ({ ...p, look: withCamera(p.look) })); // those from before the camera effects have none
} catch { /* storage off or damaged */ }
function keepPresets() {
  try { localStorage.setItem(KEEP, JSON.stringify(presets)); } catch { note('The iPhone did not store the preset. Is Safari in private mode?', { bad: true }); }
  drawPresets();
}
const describeLook = (l) => [filmName(l.film), third(Math.round(l.ev * 3)), l.grain !== 1 && `grain ${percent(l.grain)}`, l.halation !== 1 && `halation ${percent(l.halation)}`, ...cameraNames(l)].filter(Boolean).join(', ');
const sameLook = (a, b) => ['film', 'paper', 'ev', 'grain', 'halation'].every((k) => a[k] === b[k]) && same(cameraOf(a), cameraOf(b));
function drawPresets() {
  const button = (text, cls, act) => { const b = document.createElement('button'); b.textContent = text; b.className = cls; b.onclick = act; return b; };
  const at = $('presets').scrollLeft;
  $('presets').replaceChildren(button('Save current look', 'plain', naming), ...presets.map((p) => {
    const b = button(p.name, '', () => change({ ...p.look })), s = document.createElement('small');
    s.textContent = describeLook(p.look);
    b.append(s);
    b.setAttribute('aria-pressed', String(sameLook(p.look, look)));
    return b;
  }), ...(presets.length ? [button('Edit', 'plain', editing)] : []));
  $('presets').scrollLeft = at;
}
function naming() {
  $('naming-text').textContent = `${stockNames()}, ${third(Math.round(look.ev * 3))}, grain ${percent(look.grain)}, halation ${percent(look.halation)}${cameraNames(look).map((n) => `, ${n}`).join('')}`;
  $('name').value = '';
  $('name').placeholder = stockNames();
  $('naming').showModal();
}
$('naming-form').onsubmit = () => {
  const name = $('name').value.trim() || $('name').placeholder, saved = { name, look: Object.fromEntries(PARTS.map((k) => [k, look[k]])) };
  const old = presets.findIndex((p) => p.name === name);
  if (old >= 0) presets[old] = saved; else presets.push(saved); // same name: replace it
  keepPresets();
  $('presets').lastElementChild.scrollIntoView({ inline: 'end', block: 'nearest' });
};
$('naming-close').onclick = () => $('naming').close();
function editing() {
  $('rows').replaceChildren(...presets.map((p) => {
    const row = document.createElement('div'), name = document.createElement('input'), del = document.createElement('button');
    row.className = 'item';
    Object.assign(name, { type: 'text', value: p.name, maxLength: 40, autocomplete: 'off', enterKeyHint: 'done' });
    name.setAttribute('aria-label', 'Preset name');
    name.onchange = () => { p.name = name.value.trim() || p.name; name.value = p.name; keepPresets(); };
    name.onkeydown = (e) => { if (e.key === 'Enter') name.blur(); };
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${p.name}`);
    del.onclick = () => {
      if (del.dataset.sure) { presets = presets.filter((q) => q !== p); keepPresets(); row.remove(); if (!presets.length) $('editing').close(); } else { del.dataset.sure = 'yes'; del.textContent = 'Really delete?'; }
    };
    row.append(name, del);
    return row;
  }));
  $('editing').showModal();
}
$('editing-close').onclick = () => $('editing').close();

$('file').onchange = () => {
  const f = $('file').files[0];
  $('file').value = ''; // so the same photo can be chosen again
  if (!f) return;
  file = f;
  info = null;
  retried = false;
  dropTries();
  look = { ...look, ev: 0 };
  reopening = false;
  if (resume?.file[0] === f.name && resume.file[1] === f.size) { // pick up where a run with Original was cut off
    look = withCamera(resume.look);
    Object.assign(view, resume.view);
    reopening = true;
  }
  resume = null;
  refresh();
  viewId++;
  note('Reading photo', { bar: 0 });
  worker.postMessage({ type: 'open', file });
};

const dimensions = () => upright().join(' × ');

// ---- saving -------------------------------------------------------------------

const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`; };
let url = null, format = 'jpeg';
const link = (f) => { if (url) URL.revokeObjectURL(url); url = f && URL.createObjectURL(f); return url; };
$('save').onclick = () => {
  if (!info || run) return;
  $('sheet-title').textContent = 'Save photo';
  $('sheet-text').textContent = `${stockNames()}, ${dimensions()} pixels. TIFF is lossless and about ${Math.round(info.width * info.height * 3 / 1e6)} MB.`;
  $('formats').hidden = false;
  for (const id of ['share', 'download', 'sheet-bar', 'sheet-notes', 'begin', 'details']) $(id).hidden = true;
  const size = originalSize();
  $('original-time').textContent = `The Python program, ${original.duration(clockFor().total)}${size.smaller ? `, at ${MP(size.pixels)}` : ''}`;
  $('close').textContent = 'Cancel';
  $('sheet').showModal();
};
const choose = (f) => () => { format = f; for (const id of ['jpeg', 'tiff']) $(id).setAttribute('aria-checked', String(id === f)); };
$('jpeg').onclick = choose('jpeg');
$('tiff').onclick = choose('tiff');
$('fast').onclick = () => {
  saving = true;
  marker(`${dimensions()} ${format}`);
  $('sheet-title').textContent = 'Developing full size';
  $('sheet-text').textContent = 'Keep the app open.';
  $('formats').hidden = true;
  $('sheet-bar').hidden = false;
  $('sheet-bar').value = 0;
  worker.postMessage({ type: 'save', look: { ...look }, format });
};
// iOS only opens the share sheet from a tap, so it cannot follow by itself.
$('share').onclick = async () => {
  try {
    await navigator.share({ files: [result] });
    $('sheet').close();
  } catch (e) {
    if (e.name === 'AbortError') return;
    $('sheet-text').textContent = `Sharing failed (${e.message}). Download the file instead.`;
    Object.assign($('download'), { href: link(result), download: result.name, hidden: false });
  }
};
$('close').onclick = async () => {
  if (run) {
    $('sheet-title').textContent = 'Stopping…';
    $('sheet-text').textContent = 'Python finishes its current step first, so that its memory is free again.';
    $('sheet-bar').hidden = $('close').disabled = true;
    await run.stop();
    $('close').disabled = false;
  }
  $('sheet').close();
};
$('sheet').onclose = () => {
  if (run) run.stop(); else if (saving) { saving = false; worker.postMessage({ type: 'cancel' }); }
  sharpenSoon();
  result = null;
};

// ---- saving with Original ---------------------------------------------------------
//
// The Python program needs most of the memory Safari allows a page, so the
// engine behind the preview is shut down first and started again afterwards.

let run = null, resume = null; // resume: what a run that was cut off was working on
const CUT = 'pocket-darkroom-original-save';
const keepCut = (v) => { try { v ? localStorage.setItem(CUT, JSON.stringify(v)) : localStorage.removeItem(CUT); } catch { /* storage off */ } };
const MP = (n) => `${n < 995e4 ? Number((n / 1e6).toFixed(1)) : Math.floor(n / 1e6)} MP`; // 8064 × 6048 is sold as 48
/** The size Original works at: upright width and height. */
function originalSize() {
  const n = info.width * info.height, k = Math.sqrt(original.LIMIT / (info.full[0] * info.full[1])); // the crop comes afterwards
  return k >= 0.9975 ? { smaller: false, pixels: n, text: dimensions() }
    : { smaller: true, pixels: n * k * k, text: `about ${upright().map((v) => Math.round(v * k)).join(' × ')}` };
}
const clockFor = () => new original.Clock(originalSize().pixels, look, isSlide());

/** Everything about the look in Original's own terms. */
const forOriginal = () => {
  const camera = cameraOf(look, info);
  return { camera, ...original.originalSettings(look, isSlide(), stocks.films[look.film].grainArea, camera, Math.max(info.width, info.height) / Math.max(...info.full)) };
};
$('original').onclick = async () => {
  const size = originalSize(), { notes } = forOriginal();
  const rows = [
    ...(size.smaller ? [`This photo has ${MP(info.full[0] * info.full[1])}. Original is limited to 12 MP for now, because Python would need more memory than Safari may allow. It will be saved at ${MP(size.pixels)}${look.square ? ', the square part of 12' : ''}; the fast Save keeps all pixels.`] : []),
    ...notes,
    'Stay on this page with the screen on. If you switch apps or lock the iPhone, the work pauses or is lost.',
  ];
  const set = [look.ev && `Exposure ${third(Math.round(look.ev * 3)).replace(' EV', '')}`, look.grain !== 1 && `Grain ${look.grain ? percent(look.grain) : 'off'}`,
    look.halation !== 1 && `Halation ${look.halation ? percent(look.halation) : 'off'}`, ...cameraNames(look).map((n) => n[0].toUpperCase() + n.slice(1))].filter(Boolean);
  rows.push(set.length ? `Your settings: ${set.join(', ')}. Everything else is at Original’s defaults.` : 'All settings are at Original’s defaults.');
  $('sheet-title').textContent = 'Save with Original';
  $('formats').hidden = true;
  $('begin').hidden = false;
  $('begin').disabled = true;
  $('begin').textContent = size.smaller ? `Start at ${MP(size.pixels)}` : 'Start';
  const list = () => { $('sheet-notes').replaceChildren(...rows.map((t) => Object.assign(document.createElement('li'), { textContent: t }))); $('sheet-notes').hidden = false; };
  $('sheet-text').textContent = `Runs the Python program itself: ${stockNames()}, ${size.text} pixels, ${format.toUpperCase()}. Takes ${original.duration(clockFor().total)}.`;
  list();
  try {
    const { bytes } = await original.missing();
    if (bytes) rows.unshift(`${bytes > 5e6 ? 'The first time, its' : 'Its new'} files are downloaded: ${Math.max(1, Math.round(bytes / 1e6))} MB. ${isPrivate ? 'This is a Private tab, so they are deleted when you close it.' : 'After that they stay on this device and work offline.'}`);
  } catch { rows.unshift('Its files could not be checked. If this is the first time, you need a connection.'); }
  if ($('begin').hidden) return;
  list();
  $('begin').disabled = false;
};

$('begin').onclick = async () => {
  const { camera, changes } = forOriginal(), job = { file, look: { ...look }, slide: isSlide(), format, pixels: original.LIMIT, changes, camera };
  const clock = clockFor(), size = originalSize(), stop = new AbortController();
  let freed = false, wrote = '';
  const say = (text) => { $('sheet-text').textContent = text; };
  const mine = run = { stop() { stop.abort(); this.work?.stop(); return ended; } };
  let finish;
  const ended = new Promise((ok) => { finish = ok; });
  saving = true;
  clearTimeout(sharpenAt);
  for (const id of ['begin', 'sheet-notes']) $(id).hidden = true;
  $('sheet-title').textContent = 'Developing with Original';
  $('sheet-bar').hidden = false;
  $('sheet-bar').value = 0;
  say('Getting ready…');
  const remember = (stage) => { if (stage !== wrote) { wrote = stage; keepCut({ file: [file.name, file.size], look: job.look, view: { fit: view.fit, s: view.s, x: view.x, y: view.y }, stage, what: `${stockNames(job.look)}, ${MP(size.pixels)}` }); } };
  let done = null, problem = null, kept = true;
  try {
    kept = await original.fetchFiles((part) => { $('sheet-bar').value = part; say(`Downloading Original’s files, only this once… ${Math.round(part * 100)}%`); }, stop.signal);
    stop.signal.throwIfAborted();
    freed = true;
    remember('starting');
    await release();
    stop.signal.throwIfAborted();
    mine.work = original.run(job, clock, (c) => {
      const [stage] = c.stages[c.at];
      remember(stage);
      $('sheet-bar').value = c.done;
      say(`${stage}… ${original.duration(c.left).replace(/^a/, 'A')} left. ${c.awake === false ? 'Stay on this page, and touch the screen now and then: Safari did not let the app keep it on.' : 'Stay on this page; the screen stays on.'}`);
    });
    done = await mine.work.result;
  } catch (e) { if (!stop.signal.aborted) problem = e; }
  keepCut(null);
  run = null;
  saving = false;
  if (freed) { spawn(); reopen(); }
  finish();
  if (!$('sheet').open || stop.signal.aborted) return;
  $('sheet-bar').hidden = true;
  if (problem) {
    $('sheet-title').textContent = 'Original could not finish';
    say(`${problem.memory ? 'Not enough memory. The Original page, linked from About, can work at 3 or 6 MP.' : `${problem.message}${/[.!?]$/.test(problem.message) ? '' : '.'}`} Your photo and settings are unchanged.`);
    $('details').hidden = false;
    $('details').onclick = () => navigator.clipboard.writeText(`${problem.message}\n${problem.detail ?? problem.stack}\n${navigator.userAgent}`);
    $('close').textContent = 'Close';
    return;
  }
  const { width, height, fault, pictures, total } = done, off = pictures?.difference;
  offer(done.file, format, job.look, ' Original', (done.source.info.orientation ?? 1) > 4 ? [height, width] : [width, height],
    ` Developed by the Python program in ${Math.round(total)} seconds.${fault || !(off < 3) ? ` Warning: the finished file could not be confirmed (${fault || `off by ${off?.toFixed(1)}`}). Look at it before relying on it.` : ''}${kept ? '' : ' Safari did not keep Original’s files, so the next time needs a connection too.'}`);
};
/** Shut the fast engine down and wait until it has let go of its memory. */
async function release() {
  viewId++;
  dropSharp(true);
  dropTries();
  const w = worker;
  await new Promise((ok) => { w.onmessage = ({ data }) => { if (data.type === 'closed') ok(); }; w.onerror = ok; w.postMessage({ type: 'close' }); setTimeout(ok, 1500); });
  w.terminate(); // messages to an ended worker are ignored
}

// ---- about, offline, updates -----------------------------------------------------

function describe() {
  const used = memory && `Memory used at most: ${Math.round((memory.gpu + memory.wasm + memory.js) / 1e6)} MB, as far as the app can count`;
  const rows = [[info.model, info.kind, info.compression].filter(Boolean).join(', '), ...(info.taken?.[0] ? [`Taken ${info.taken[0].replace(':', '-').replace(':', '-')}`] : []), ...(used ? [used] : []), ...(info.notes ?? [])];
  $('photo-info').replaceChildren(...rows.map((t) => Object.assign(document.createElement('p'), { textContent: t, className: 'dim' })));
}
$('about').onclick = () => $('info').showModal();
$('info-close').onclick = () => $('info').close();

let isPrivate = false;
privateTab().then((yes) => {
  isPrivate = yes;
  for (const id of ['private', 'naming-private']) $(id).hidden = !yes;
  if (yes && document.body.dataset.offline) $('offline').textContent = 'Ready to use offline until this Private tab is closed. Presets are deleted then too.';
});
let update = null;
function offerUpdate() {
  note('A new version is ready.', { act: ['Reload', () => { update.postMessage('activate'); }] });
}
/** Original's files, if they were ever chosen, follow each new version of the app. */
async function keepOriginal() {
  try { const m = await original.missing(); if (m.begun && m.files.length && !saving) await original.fetchFiles(); } catch { /* next time */ }
}
let offlineSet = false;
async function offline() {
  if (offlineSet) return; // the engine can start more than once
  offlineSet = true;
  const sw = navigator.serviceWorker;
  if (!sw || !isSecureContext) { $('offline').textContent = 'Offline use is not available in this browser.'; return; }
  try {
    $('offline').textContent = 'Preparing for offline use…';
    const had = !!sw.controller;
    sw.addEventListener('controllerchange', () => { if (had && !saving) location.reload(); });
    sw.addEventListener('message', ({ data }) => {
      if (data.offline === true) { $('offline').textContent = isPrivate ? 'Ready to use offline until this Private tab is closed. Presets are deleted then too.' : 'Ready to use offline.'; document.body.dataset.offline = 'yes'; keepOriginal(); }
      else if (data.offline) $('offline').textContent = `Not ready for offline use yet: ${data.offline}`;
    });
    const reg = await sw.register('./sw.js', { updateViaCache: 'none' });
    const waiting = () => { if (reg.waiting && sw.controller) { update = reg.waiting; if ($('note').hidden) offerUpdate(); } };
    waiting();
    reg.addEventListener('updatefound', () => reg.installing?.addEventListener('statechange', waiting));
    await sw.ready;
    // The app itself is stored first; the other films follow in the background.
    (reg.active ?? sw.controller).postMessage('store the rest');
    navigator.storage?.persist?.();
  } catch (e) {
    $('offline').textContent = `Offline use could not be set up: ${e.message}`;
  }
}

empty();
refresh();
spawn();
try {
  const cut = localStorage.getItem('pocket-darkroom-saving');
  if (cut) note(`The last save (${cut}) was cut off. If you did not close the app, the iPhone probably ran out of memory.`, { bad: true });
  marker(null);
  const lost = JSON.parse(localStorage.getItem(CUT));
  if (lost) {
    keepCut(null);
    resume = lost;
    if (stocks.films[lost.look.film]) { look = withCamera(lost.look); refresh(); }
    note(`Save with Original was cut off (${lost.what}, at “${lost.stage}”) because the page closed or reloaded. If you did not do that, Safari probably ran out of memory. Nothing was saved. Open the same photo again and your settings and zoom come back.`, { bad: true });
  }
} catch { /* storage off */ }
if ($('file').files.length) $('file').onchange(); // chosen while the app was still loading
window.app = { get look() { return look; }, get info() { return info; }, get settled() { return settled(); }, get view() { return { ...view, screen, box: info && visible(), matrix: info && matrix() }; },
  get memory() { return memory; }, get presets() { return presets; }, get tried() { return [...tries.done.keys()]; } }; // for the tests
