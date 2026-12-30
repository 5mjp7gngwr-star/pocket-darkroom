import { privateTab } from '../private.js';
import { leash } from '../stop.js';
import { compare } from './compare.js';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const { films, papers } = await (await fetch('./engine/stocks.json')).json();
for (const f of films) $('film').add(new Option(f.slide ? `${f.name} (slide)` : f.name, f.id));
for (const p of papers) $('paper').add(new Option(p.name, p.id));
$('film').value = 'kodak_portra_400';
$('paper').value = 'kodak_portra_endura';

// If Safari closes the page (usually for memory) no error can be shown, so keep
// a note of the current step and report it on the next visit.
const NOTE = 'pocket-darkroom-original-run';
const remember = (text) => { try { text ? localStorage.setItem(NOTE, text) : localStorage.removeItem(NOTE); } catch { /* private mode */ } };
const recall = () => { try { return localStorage.getItem(NOTE); } catch { return null; } };

let worker, hold, ready = false, running = false, report = '', step = '', setup = '', startTimes = '', result = null, shown = 0;
let list = [], changes = {};
const busy = () => {
  $('go').disabled = !ready || running || !$('file').files.length || !list.length;
  $('synth').disabled = !ready || running || !list.length;
  $('stop').hidden = !running;
};
function spawn() {
  worker?.terminate();
  ready = false;
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => handlers[data.type](data);
  worker.onerror = (e) => fail(`Could not start: ${e.message || 'a file did not load'}`, '', false);
  hold = leash(worker);
  worker.postMessage({ type: 'start' });
  busy();
}
function fail(message, detail, restart) {
  $('error').textContent = message;
  $('status').textContent = 'Stopped';
  report = `ERROR ${message}\nLast step: ${step}\n${setup}\n${navigator.userAgent}\n${detail ?? ''}`;
  $('copy').hidden = false;
  running = false;
  remember(null);
  if (restart) spawn();
  busy();
}

// ---- settings: every one spektrafilm has, with its own names and defaults --------
const GROUPS = { camera: 'Camera', enlarger: 'Enlarger', scanner: 'Scanner', 'film_render.grain': 'Grain', 'film_render.halation': 'Halation',
  'film_render.dir_couplers': 'Couplers', film_render: 'Film', print_render: 'Print', io: 'Input and output', settings: 'Calculation', debug: 'Tests' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const group = (path) => Object.keys(GROUPS).filter((g) => path.startsWith(`${g}.`)).sort((a, b) => b.length - a.length)[0];

function editor(s) {
  const now = s.path in changes ? changes[s.path] : s.value;
  const span = el('span', { textContent: s.path.slice(group(s.path).length + 1).replaceAll('_', ' ').replaceAll('.', ': ') });
  let input, read;
  if (typeof s.value === 'boolean') {
    input = el('input', { type: 'checkbox', checked: now });
    read = () => input.checked;
  } else if (s.choices) {
    input = el('select', {}, ...s.choices.map((c) => new Option(c, c)));
    input.value = now;
    read = () => input.value;
  } else {
    const many = Array.isArray(s.value);
    input = el('input', { type: 'text', inputMode: many ? 'text' : 'decimal', autocomplete: 'off', value: many ? now.join(' ') : now });
    read = () => {
      const v = input.value.trim().split(many ? /[\s;]+/ : /$^/).map((x) => (x === '' ? NaN : Number(x.replace(',', '.'))));
      if (v.length !== (many ? s.value.length : 1) || v.some(Number.isNaN)) return undefined;
      return many ? v : v[0];
    };
  }
  const label = el('label', { className: same(now, s.value) ? '' : 'changed' }, span, input);
  input.onchange = () => {
    const v = read();
    if (v === undefined) { // not a number: put back what was there
      const was = s.path in changes ? changes[s.path] : s.value;
      input.value = Array.isArray(was) ? was.join(' ') : was;
      return;
    }
    if (same(v, s.value)) delete changes[s.path]; else changes[s.path] = v;
    label.className = same(v, s.value) ? '' : 'changed';
    hint();
  };
  return label;
}
function draw() {
  const open = new Set([...$('settings').querySelectorAll('details[open]')].map((d) => d.dataset.group));
  $('settings').replaceChildren(...Object.entries(GROUPS).map(([g, name]) => {
    const d = el('details', { open: open.has(g) }, el('summary', { textContent: name }), ...list.filter((s) => group(s.path) === g).map(editor));
    d.dataset.group = g;
    return d;
  }));
  hint();
}
function hint() {
  const value = (p) => (p in changes ? changes[p] : list.find((s) => s.path === p)?.value);
  const lines = [];
  if (value('io.scan_film')) lines.push('The film itself is scanned, so the paper is not used. To print it, turn off “scan film” under Input and output.');
  if (list.length && value('io.output_color_space') !== 'sRGB') lines.push('Files carry no colour profile: only sRGB looks right in other apps.');
  $('hint').textContent = lines.join(' ');
  $('reset').hidden = !Object.keys(changes).length;
}
const describe = () => { list = []; busy(); if (ready) worker.postMessage({ type: 'describe', id: ++shown, film: $('film').value, paper: $('paper').value }); };
$('film').onchange = () => { changes = {}; describe(); }; // each film brings its own settings, as in the original
$('paper').onchange = describe;
$('reset').onclick = () => { changes = {}; draw(); };

// ---- results -------------------------------------------------------------------------
function table(t, rows) { t.replaceChildren(...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', { textContent: c }))))); }
/** Show a picture and compare what the canvas then holds with the pixels from the file. */
function picture(canvas, { data, width, height }) {
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.putImageData(new ImageData(data, width, height), 0, 0);
  return compare(c.getImageData(0, 0, width, height).data, data, width, height);
}
/** Lines for the report, and whether all is well. */
function check(d) {
  if (!d.pictures) return { ok: false, rows: [['Preview against saved file', `not checked: ${d.fault}`]] };
  const say = (r) => `${r.ok ? 'matches' : 'DIFFERENT'} (${(r.identical * 100).toFixed(1)}% of pixels identical, average area off by ${r.mean.toFixed(2)}, worst ${r.worst.toFixed(1)} of 255)`;
  const view = picture($('view'), d.pictures.view), zoom = picture($('zoom'), d.pictures.zoom), file = d.pictures.difference;
  return { ok: view.ok && zoom.ok && file < 3, rows: [['Preview against saved file', say(view)], ['Actual pixels against saved file', say(zoom)],
    ['Saved file against developed picture', `${file < 3 ? 'matches' : 'DIFFERENT'} (average area off by ${file.toFixed(2)} of 255)`]] };
}
const mb = (n) => `${(n / 1e6).toFixed(0)} MB`, sec = (s) => `${s.toFixed(1)} s`;
const handlers = {
  status(d) { $('status').textContent = step = d.text; if (running) remember(`${d.text}\n${setup}`); },
  started(d) {
    ready = true;
    startTimes = Object.entries(d.times).map(([k, v]) => `${k}: ${sec(v / 1000)}`).join(', ');
    $('status').textContent = 'Ready';
    $('replaced').replaceChildren(...Object.entries(d.replaced).flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
    describe();
    keepOffline();
  },
  settings(d) { if (d.id === shown) { list = d.list; draw(); busy(); } },
  error(d) { fail(d.message, d.detail, d.fatal && ready); },
  done(d) {
    running = false;
    remember(null);
    const turned = (d.source.info.orientation ?? 1) > 4, size = (w, h) => (turned ? `${h} × ${w}` : `${w} × ${h}`);
    $('results').hidden = false;
    const checked = check(d);
    $('pictures').hidden = !d.pictures;
    if (!checked.ok) $('error').textContent = 'The picture on this page could not be matched with the saved file. The saved file may still be right: please send the report.';
    const times = Object.entries(d.times).map(([k, v]) => [k, sec(v)]);
    times.push(['Total', sec(d.total)]);
    table($('times'), times);
    const mem = [['Python memory, peak', mb(d.memory.peak)], ['Python memory before this photo', mb(d.memory.before)], ['Program files unpacked in memory', mb(d.memory.unpacked)],
      ['Picture', `${size(d.width, d.height)} (${(d.width * d.height / 1e6).toFixed(1)} MP)`], ['Raw photo', size(...d.source.full)], ['File', `${mb(d.file.size)} ${d.file.type.slice(6).toUpperCase()}`]];
    table($('mem'), mem);
    table($('checks'), checked.rows);
    report = [['Original mode', 'spektrafilm 0.3.4'], ...times, ...mem, ...checked.rows].map((r) => r.join(': ')).join('\n') + `\n${setup}\nStart: ${startTimes}\n${navigator.userAgent}`;
    result = new File([d.file], `pocket-darkroom-original.${d.file.type === 'image/tiff' ? 'tif' : 'jpg'}`, { type: d.file.type });
    $('copy').hidden = false;
    $('status').textContent = `Finished in ${sec(d.total)}`;
    busy();
  },
};
let lock = null;
function develop(file) {
  $('error').textContent = '';
  $('copy').hidden = true;
  $('copy').textContent = 'Copy report';
  running = true;
  const pixels = { 3: 2016 * 1512, 6: 2856 * 2142, 12: 4032 * 3024 }[$('size').value];
  setup = `${isPrivate ? 'Private tab. ' : ''}Settings: ${$('film').value} on ${$('paper').value}, ${$('size').value} MP, ${file ? `DNG ${mb(file.size)}` : 'no file'}, changed: ${JSON.stringify(changes)}`;
  step = $('status').textContent = 'Starting…';
  remember(`${step}\n${setup}`);
  busy();
  navigator.wakeLock?.request('screen').then((l) => { lock?.release(); lock = l; }, () => {}); // a dark screen would pause the work
  worker.postMessage({ type: 'develop', file, pixels, film: $('film').value, paper: $('paper').value, changes, format: $('format').value, alive: hold.alive });
}
$('file').onchange = busy;
$('go').onclick = () => develop($('file').files[0]);
$('synth').onclick = () => develop(null);
$('stop').onclick = async () => {
  $('stop').disabled = true;
  worker.onmessage = null;
  $('status').textContent = 'Stopping… Python finishes its current step first.';
  await hold.end();
  $('stop').disabled = false;
  running = false;
  remember(null);
  spawn();
};
$('save').onclick = async () => {
  if (navigator.canShare?.({ files: [result] })) {
    try { await navigator.share({ files: [result] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(result);
  el('a', { href: url, download: result.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(report); $('copy').textContent = 'Copied'; } catch { $('error').textContent = report; }
};
window.lastReport = () => report; // for the automated tests

const isPrivate = await privateTab();
$('private').hidden = !isPrivate;
// ---- offline ----------------------------------------------------------------------------
async function keepOffline() {
  const say = (t) => { $('offline').firstChild.textContent = t; };
  if (!navigator.serviceWorker) return;
  try {
    say('Storing for offline use…');
    await navigator.serviceWorker.register('./sw.js');
    await navigator.serviceWorker.ready;
    say(isPrivate ? 'Works offline until this Private tab is closed.' : 'Works offline.');
  } catch { say('Not stored for offline use.'); }
}
const old = await navigator.serviceWorker?.getRegistration('./');
if (old?.waiting) { // a newer version is stored: change over before anything has loaded
  await new Promise((ok) => { navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }); old.waiting.postMessage('activate'); setTimeout(ok, 3000); });
  location.reload();
} else spawn();
const cut = recall();
if (cut) {
  [step, setup] = cut.split('\n');
  $('error').textContent = 'The last run was cut off: the page closed or reloaded before it finished. If you did not do that, Safari probably ran out of memory.';
  report = `CUT OFF\nLast step: ${step}\n${setup}\n${navigator.userAgent}`;
  $('copy').hidden = false;
  remember(null);
}
