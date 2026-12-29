import { catalogue } from './tables.js';
const $ = (id) => document.getElementById(id);

const DEFAULT = { film: 'kodak_portra_400', paper: 'kodak_portra_endura', ev: 0, grain: 1, halation: 1 };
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
    hint: '100% matches spektrafilm. Use Actual pixels to judge it.' },
  halation: { name: 'Halation', min: 0, max: 500, step: 10, to: (n) => n / 100, from: (v) => Math.round(v * 100), show: (n) => (n ? `${n}%` : 'Off'),
    hint: '100% matches spektrafilm. Red glow around bright edges.' },
};
const TABS = [['film', 'Film'], ['paper', 'Paper'], ...Object.entries(SLIDERS).map(([k, s]) => [k, s.name])];

let worker, file = null, info = null, look = { ...DEFAULT }, tab = 'film';
let normal = null, detail = null, zoom = null, holding = false, retried = false, result = null, saving = false, shown = '';

// ---- worker ---------------------------------------------------------------

function spawn() {
  worker?.terminate();
  worker = new Worker('./app-worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => on[data.type]?.(data);
  worker.onerror = (e) => on.error({ message: e.message || 'The app could not start. Check the connection and reload.', fatal: false });
  worker.postMessage({ type: 'prepare', film: look.film });
}
const ask = () => { if (info) worker.postMessage({ type: 'look', look: { ...look }, box: zoom }); };

const on = {
  ready() { offline(); },
  progress(d) {
    if (saving) { $('sheet-bar').hidden = false; $('sheet-bar').value = d.value; } else note(d.text, { bar: d.value });
  },
  opened(d) {
    info = { ...d.info, width: d.width, height: d.height };
    normal = { before: d.before };
    document.body.classList.remove('empty');
    for (const id of ['controls', 'compare', 'save', 'match', 'zoom', 'photo']) $(id).hidden = false;
    $('welcome').hidden = true;
    note('Developing…');
    describe();
    draw();
    ask();
  },
  preview(d) {
    normal.image?.close();
    normal.image = d.image;
    shown = JSON.stringify([d.look, null]);
    retried = false;
    note('');
    if (!zoom) draw();
  },
  detail(d) {
    if (!zoom) { d.image.close(); d.before.close(); return; }
    detail?.image.close(); detail?.before.close();
    detail = d;
    shown = JSON.stringify([d.look, d.box]);
    retried = false;
    note('');
    if (!drag) { offset = [0, 0]; draw(); }
  },
  saved(d) {
    marker(null);
    saving = false;
    const ext = d.format === 'tiff' ? 'tif' : 'jpg';
    result = new File([d.file], `${filmName(d.look.film)} ${stamp()}.${ext}`.replace(/[^\w. ()-]/g, ''), { type: d.file.type });
    const can = navigator.canShare?.({ files: [result] });
    $('sheet-title').textContent = 'Ready';
    $('sheet-text').textContent = `${info.width} × ${info.height} pixels, ${(result.size / 1e6).toFixed(1)} MB.${can && ext === 'jpg' ? ' In the share sheet, choose Save Image.' : ''}`;
    $('sheet-bar').hidden = true;
    $('share').hidden = !can;
    $('download').hidden = can;
    if (!can) Object.assign($('download'), { href: link(result), download: result.name });
    $('close').textContent = 'Done';
  },
  cancelled() { marker(null); },
  error(d) {
    marker(null);
    const was = saving;
    saving = false;
    if ($('sheet').open) $('sheet').close();
    if (d.fatal) {
      spawn();
      // iOS takes the GPU away from apps in the background: pick up once.
      if (info && file && !retried) { retried = true; note('Restarting the engine…'); reopen(); return; }
    }
    if (!info) empty();
    note(`${was ? 'Saving failed: ' : ''}${d.message}`, { bad: true, act: ['Copy details', () => navigator.clipboard.writeText(`${d.message}\n${d.stack}\n${navigator.userAgent}`)] });
  },
};

function empty() {
  document.body.classList.add('empty');
  for (const id of ['controls', 'compare', 'save', 'match', 'zoom', 'photo']) $(id).hidden = true;
  $('welcome').hidden = false;
}
function reopen() { leaveZoom(); worker.postMessage({ type: 'open', file }); }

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

// ---- drawing ------------------------------------------------------------------

const TURN = { 1: [1, 0, 0, 1], 2: [-1, 0, 0, 1], 3: [-1, 0, 0, -1], 4: [1, 0, 0, -1], 5: [0, 1, 1, 0], 6: [0, 1, -1, 0], 7: [0, -1, -1, 0], 8: [0, -1, 1, 0] };
const turn = () => TURN[info.orientation] ?? TURN[1];
const swapped = () => (info.orientation ?? 1) > 4;
let offset = [0, 0], drag = null;

function draw() {
  const set = zoom ? detail : normal;
  const bmp = set && (holding ? set.before : set.image ?? set.before);
  $('tag').hidden = !holding;
  if (!bmp || !info) return;
  const c = $('photo'), [w, h] = swapped() ? [bmp.height, bmp.width] : [bmp.width, bmp.height];
  c.width = w; c.height = h;
  const g = c.getContext('2d'), m = turn();
  // Rotate about the centre; the offsets put the result back at the origin.
  g.setTransform(...m, w / 2, h / 2);
  g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  const box = $('stage').getBoundingClientRect(), r = devicePixelRatio;
  const k = zoom ? 1 / r : Math.min(box.width / w, box.height / h);
  c.style.width = `${w * k}px`; c.style.height = `${h * k}px`;
  c.style.imageRendering = zoom ? 'pixelated' : 'auto';
  c.style.transform = zoom ? `translate(${offset[0]}px, ${offset[1]}px)` : '';
}
addEventListener('resize', () => { if (!info) return; if (zoom) zoomTo(centre()); else draw(); });

/** Screen point to a position in the stored (unrotated) photo, 0..1. */
function locate(x, y) {
  const r = $('photo').getBoundingClientRect(), m = turn();
  const u = (x - r.left) / r.width - 0.5, v = (y - r.top) / r.height - 0.5;
  const p = [m[0] * u + m[1] * v + 0.5, m[2] * u + m[3] * v + 0.5].map((q) => Math.min(1, Math.max(0, q)));
  return zoom ? [(zoom.x + p[0] * zoom.w) / info.width, (zoom.y + p[1] * zoom.h) / info.height] : p;
}
const centre = () => (zoom ? [(zoom.x + zoom.w / 2) / info.width, (zoom.y + zoom.h / 2) / info.height] : [0.5, 0.5]);
function zoomTo([u, v]) {
  const box = $('stage').getBoundingClientRect(), r = Math.min(3, devicePixelRatio);
  let [w, h] = [box.width * r, box.height * r].map(Math.ceil);
  if (swapped()) [w, h] = [h, w];
  w = Math.min(w, info.width); h = Math.min(h, info.height);
  const put = (p, n, size) => Math.round(Math.min(size - n, Math.max(0, p * size - n / 2)) / 32) * 32;
  zoom = { x: put(u, w, info.width), y: put(v, h, info.height), w, h };
  zoom.w = Math.min(w, info.width - zoom.x); zoom.h = Math.min(h, info.height - zoom.y);
  $('zoom').setAttribute('aria-pressed', 'true');
  note('Developing actual pixels…');
  ask();
}
function leaveZoom() {
  const back = !!zoom;
  zoom = null; offset = [0, 0];
  detail?.image.close(); detail?.before.close();
  detail = null;
  $('zoom').setAttribute('aria-pressed', 'false');
  if (back && info) { note(''); draw(); ask(); }
}
$('zoom').onclick = () => (zoom ? leaveZoom() : zoomTo([0.5, 0.5]));

let lastTap = 0;
$('stage').onpointerdown = (e) => {
  if (!info || drag) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  $('stage').setPointerCapture(e.pointerId);
};
$('stage').onpointermove = (e) => {
  if (drag?.id !== e.pointerId) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) > 8) drag.moved = true;
  if (zoom && drag.moved) { offset = [dx, dy]; $('photo').style.transform = `translate(${dx}px, ${dy}px)`; }
};
$('stage').onpointerup = $('stage').onpointercancel = (e) => {
  if (drag?.id !== e.pointerId) return;
  const { moved } = drag;
  drag = null;
  if (moved) {
    lastTap = 0;
    if (zoom) { const b = $('stage').getBoundingClientRect(); zoomTo(locate(b.left + b.width / 2, b.top + b.height / 2)); }
  } else if (e.type === 'pointerup' && e.timeStamp - lastTap < 350) {
    lastTap = 0;
    if (zoom) leaveZoom(); else zoomTo(locate(e.clientX, e.clientY));
  } else {
    lastTap = e.timeStamp;
    if (zoom) { offset = [0, 0]; draw(); } // a result may have arrived meanwhile
  }
};

// Hold to compare.
const hold = (v) => { if (holding !== v) { holding = v; $('compare').textContent = v ? 'Before' : 'Hold to compare'; draw(); } };
$('compare').onpointerdown = (e) => { $('compare').setPointerCapture(e.pointerId); hold(true); };
$('compare').onpointerup = $('compare').onpointercancel = () => hold(false);
$('compare').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') hold(true); };
$('compare').onkeyup = $('compare').onblur = () => hold(false);
document.addEventListener('contextmenu', (e) => { if (!e.target.closest('a')) e.preventDefault(); });

// ---- controls -----------------------------------------------------------------

const stocks = await catalogue().catch((e) => { note(`${e.message}. Reload to try again.`, { bad: true }); throw e; });
const short = (n) => n.replace(/^(Kodak Professional|Kodak|Fujifilm) /, '').replace('Vision ', '').replace(' (Push 1)', ' +1').replace(' (Push 2)', ' +2');
const filmName = (f) => short(stocks.films[f].name);
const maker = (n) => n.split(' ')[0];

function strip(id, list, detailText) {
  $(id).replaceChildren(...Object.entries(list).map(([k, v]) => {
    const b = document.createElement('button'), s = document.createElement('small');
    b.dataset.value = k;
    b.setAttribute('role', 'radio');
    s.textContent = detailText(v);
    b.append(short(v.name), s);
    b.onclick = () => { change({ [id]: k }); b.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' }); };
    return b;
  }));
}
strip('film', stocks.films, (f) => `${maker(f.name)}${f.cine ? ' cinema' : ''}${/Push/.test(f.name) ? ' pushed' : ''}`);
strip('paper', stocks.papers, (p) => `${maker(p.name)}${p.film ? ' cinema print' : ''}`);
$('tabs').replaceChildren(...TABS.map(([k, name]) => {
  const b = document.createElement('button');
  b.textContent = name;
  b.dataset.tab = k;
  b.setAttribute('role', 'tab');
  b.onclick = () => { tab = k; refresh(); $(k)?.querySelector('[aria-checked=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' }); };
  return b;
}));

const matches = () => ['ev', 'grain', 'halation'].every((k) => look[k] === DEFAULT[k]);
function refresh() {
  for (const b of $('tabs').children) b.setAttribute('aria-selected', b.dataset.tab === tab);
  $('film').hidden = tab !== 'film';
  $('paper').hidden = tab !== 'paper';
  for (const id of ['film', 'paper']) for (const b of $(id).children) b.setAttribute('aria-checked', b.dataset.value === look[id]);
  // The paper made for this film comes first, the rest keep their order.
  const order = Object.keys(stocks.papers), best = stocks.films[look.film].paper;
  order.unshift(...order.splice(order.indexOf(best), 1));
  if ($('paper').firstChild.dataset.value !== best) $('paper').append(...order.map((k) => $('paper').querySelector(`[data-value=${k}]`)));
  for (const b of $('paper').children) {
    const p = stocks.papers[b.dataset.value];
    b.lastChild.textContent = `${maker(p.name)}${p.film ? ' cinema print' : ''}${b.dataset.value === best ? ' · suggested' : ''}`;
  }
  const s = SLIDERS[tab];
  $('slide').hidden = !s;
  if (s) {
    const n = s.from(look[tab]);
    Object.assign($('range'), { min: s.min, max: s.max, step: s.step });
    $('range').value = n;
    $('range').setAttribute('aria-label', s.name);
    $('range').setAttribute('aria-valuetext', s.show(n));
    $('value').textContent = s.show(n);
    $('hint').textContent = s.hint;
    $('reset').style.visibility = look[tab] === DEFAULT[tab] ? 'hidden' : '';
  }
  $('match').textContent = matches() ? 'Matches spektrafilm' : 'Adjusted';
}
function change(c) {
  Object.assign(look, c);
  refresh();
  ask();
}
$('range').oninput = () => {
  const v = SLIDERS[tab].to(Number($('range').value));
  if (v !== look[tab]) change({ [tab]: v });
};
$('reset').onclick = () => change({ [tab]: DEFAULT[tab] });

$('file').onchange = () => {
  const f = $('file').files[0];
  $('file').value = ''; // so the same photo can be chosen again
  if (!f) return;
  file = f;
  info = null;
  retried = false;
  look = { ...look, ev: 0 };
  refresh();
  leaveZoom();
  note('Reading photo', { bar: 0 });
  worker.postMessage({ type: 'open', file });
};

// ---- saving -------------------------------------------------------------------

const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`; };
let url = null;
const link = (f) => { if (url) URL.revokeObjectURL(url); url = f && URL.createObjectURL(f); return url; };
$('save').onclick = () => {
  if (!info) return;
  $('sheet-title').textContent = 'Save photo';
  $('sheet-text').textContent = `${filmName(look.film)} on ${short(stocks.papers[look.paper].name)}, ${info.width} × ${info.height} pixels. TIFF is lossless and about ${Math.round(info.width * info.height * 3 / 1e6)} MB.`;
  $('formats').hidden = false;
  for (const id of ['share', 'download', 'sheet-bar']) $(id).hidden = true;
  $('close').textContent = 'Cancel';
  $('sheet').showModal();
};
const start = (format) => () => {
  saving = true;
  marker(`${info.width} × ${info.height} ${format}`);
  $('sheet-title').textContent = 'Developing full size';
  $('sheet-text').textContent = 'Keep the app open.';
  $('formats').hidden = true;
  $('sheet-bar').hidden = false;
  $('sheet-bar').value = 0;
  worker.postMessage({ type: 'save', look: { ...look }, format });
};
$('jpeg').onclick = start('jpeg');
$('tiff').onclick = start('tiff');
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
$('close').onclick = () => $('sheet').close();
$('sheet').onclose = () => {
  if (saving) { saving = false; worker.postMessage({ type: 'cancel' }); }
  result = null;
};

// ---- about, offline, updates -----------------------------------------------------

function describe() {
  const rows = [[info.model, info.kind, info.compression].filter(Boolean).join(', '), ...(info.notes ?? [])];
  $('photo-info').replaceChildren(...rows.map((t) => Object.assign(document.createElement('p'), { textContent: t, className: 'dim' })));
}
$('about').onclick = () => $('info').showModal();
$('info-close').onclick = () => $('info').close();

let update = null;
function offerUpdate() {
  note('A new version is ready.', { act: ['Reload', () => { update.postMessage('activate'); }] });
}
async function offline() {
  const sw = navigator.serviceWorker;
  if (!sw || !isSecureContext) { $('offline').textContent = 'Offline use is not available in this browser.'; return; }
  try {
    $('offline').textContent = 'Preparing for offline use…';
    const had = !!sw.controller;
    sw.addEventListener('controllerchange', () => { if (had) location.reload(); });
    sw.addEventListener('message', ({ data }) => {
      if (data.offline === true) { $('offline').textContent = 'Ready to use offline.'; document.body.dataset.offline = 'yes'; }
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
} catch { /* storage off */ }
if ($('file').files.length) $('file').onchange(); // chosen while the app was still loading
window.app = { get look() { return look; }, get info() { return info; }, get zoom() { return zoom; }, get settled() { return !!info && shown === JSON.stringify([look, zoom]); } }; // for the tests
