const $ = (id) => document.getElementById(id);
const { films, papers } = await (await fetch('./data/tables.json')).json();
for (const [v, f] of Object.entries(films)) $('film').add(new Option(f.name, v));
for (const [v, p] of Object.entries(papers)) $('paper').add(new Option(p.name, v));

// If Safari kills the page (usually for memory) no error can be shown, so keep
// a note of the current step and report it on the next visit.
const NOTE = 'pocket-darkroom-run';
let setup = '';
const remember = (step) => { try { step ? localStorage.setItem(NOTE, `${step}\n${setup}`) : localStorage.removeItem(NOTE); } catch { /* private mode */ } };
const recall = () => { try { return localStorage.getItem(NOTE); } catch { return null; } };

let worker, report = '', url, running = false;
function spawn() {
  worker?.terminate();
  worker = new Worker('./test-worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => handlers[data.type](data);
  worker.onerror = (e) => fail(`Worker failed: ${e.message || 'could not load'}`, true);
}
const busy = (on) => { running = on; $('synth').disabled = on; $('go').disabled = on || !$('file').files.length; };
function fail(message, restart) {
  $('error').textContent = message;
  $('status').textContent = 'Stopped';
  report = `ERROR ${message}\nLast step: ${lastStep}\n${setup}\n${navigator.userAgent}`;
  $('copy').hidden = false;
  remember(null);
  if (restart) spawn();
  busy(false);
}
function table(el, rows) {
  el.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr');
    for (const c of r) tr.insertCell().textContent = c;
    return tr;
  }));
}
/** Draw a bitmap honouring the EXIF orientation of the DNG. */
function draw(canvas, bmp, o) {
  const swap = o > 4, w = bmp.width, h = bmp.height;
  canvas.width = swap ? h : w;
  canvas.height = swap ? w : h;
  const M = { 1: [1, 0, 0, 1, 0, 0], 2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w] };
  const c = canvas.getContext('2d');
  c.setTransform(...(M[o] ?? M[1]));
  c.drawImage(bmp, 0, 0);
  bmp.close();
}
const mb = (n) => `${(n / 1e6).toFixed(0)} MB`;
let info = {}, gpu = '', lastStep = '';
const handlers = {
  status: (d) => { $('status').textContent = lastStep = d.text; remember(d.text); },
  info: (d) => { info = d.info; gpu = d.gpu; },
  error: (d) => fail(`${d.message}\n${d.stack}`, d.fatal),
  done(d) {
    $('results').hidden = false;
    draw($('view'), d.view, d.orientation);
    draw($('zoom'), d.zoom, 1);
    const mp = info.width * info.height / 1e6;
    const times = Object.entries(d.times).map(([k, v]) => [k, `${Math.round(v)} ms`]);
    times.push(['Total', `${(d.total / 1000).toFixed(2)} s`]);
    table($('times'), times);
    const m = d.memory;
    const mem = [
      ['GPU buffers, peak', mb(m.gpu)], ['WebAssembly, peak', mb(m.wasm)], ['JavaScript buffers, peak', mb(m.js)],
      ['Tracked total', mb(m.gpu + m.wasm + m.js)],
      ['Image', `${info.width} × ${info.height} (${mp.toFixed(1)} MP)`],
      ['Source', [info.model, info.kind, info.compression, info.bits && `${info.bits}-bit`].filter(Boolean).join(', ')],
      ['Tiles', `${d.tiles} of ${d.core} px, ${d.margin} px overlap`], ['Pixel on film', `${d.pixelUm.toFixed(2)} µm`],
      ['Auto exposure', `${d.ae.toFixed(2)} EV`], ['GPU', gpu || 'not reported'],
    ];
    if (d.stats.tilesDecoded) mem.push(['Raw tiles decoded', String(d.stats.tilesDecoded)]);
    for (const n of [...(info.notes ?? []), d.note].filter(Boolean)) mem.push(['Note', n]);
    table($('mem'), mem);
    report = [...times, ...mem].map((r) => r.join(': ')).join('\n') + `\n${setup}\n${navigator.userAgent}`;
    $('copy').hidden = false;
    remember(null);
    if (url) URL.revokeObjectURL(url);
    url = null;
    $('download').replaceChildren();
    if (d.file) {
      const ext = d.file.type === 'image/tiff' ? 'tif' : 'jpg';
      times.push([`Saved ${ext}`, mb(d.file.size)]);
      url = URL.createObjectURL(d.file);
      const a = Object.assign(document.createElement('a'), { href: url, download: `pocket-darkroom.${ext}`, textContent: `Save ${ext} (${mb(d.file.size)})` });
      $('download').append(a);
    }
    $('status').textContent = `Finished in ${(d.total / 1000).toFixed(1)} s`;
    busy(false);
  },
};
function start(extra) {
  $('error').textContent = '';
  $('status').textContent = 'Starting…';
  busy(true);
  const on = (id) => $(id).checked;
  const f = extra.file;
  setup = `Settings: ${$('film').value} on ${$('paper').value}, EV ${$('ev').value}, tile ${$('core').value}, ${['grain', 'halation', 'couplers', 'profile', 'ondevice'].filter(on).join(' + ')}${$('save').value && `, file ${$('save').value}`}; `
    + (f ? `file ${f.name.split('.').pop()} ${mb(f.size)}` : 'synthetic 48 MP');
  $('copy').textContent = 'Copy report';
  $('copy').hidden = true;
  lastStep = 'Starting…';
  remember(lastStep);
  worker.postMessage({ film: $('film').value, ev: Number($('ev').value), save: $('save').value, paper: $('paper').value, onDevice: on('ondevice'),
    options: { core: Number($('core').value), grain: on('grain'), halation: on('halation'), couplers: on('couplers'), profile: on('profile') }, ...extra });
}
$('file').onchange = () => busy(running); // a new choice must not start a second run
$('go').onclick = () => start({ file: $('file').files[0] });
$('synth').onclick = () => start({ synthetic: [8064, 6048] });
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(report); $('copy').textContent = 'Copied'; }
  catch { $('error').textContent = report; }
};
// For the automated tests.
window.lastReport = () => report;
if (!window.isSecureContext) fail('This page must be opened over https:// (or localhost): WebGPU is switched off on plain http.');
spawn();
const cut = recall();
if (cut && window.isSecureContext) {
  [lastStep, setup] = cut.split('\n');
  fail('The last run was cut off: the page closed or reloaded before it finished. If you did not do that, Safari probably ran out of memory.');
}
window.ready = true;
