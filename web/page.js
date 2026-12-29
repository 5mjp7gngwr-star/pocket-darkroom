const $ = (id) => document.getElementById(id);
const FILMS = [['kodak_portra_400', 'Portra 400'], ['kodak_gold_200', 'Gold 200'], ['kodak_ektar_100', 'Ektar 100'], ['fujifilm_pro_400h', 'Pro 400H']];
for (const [v, t] of FILMS) $('film').add(new Option(t, v));

let worker, report = '', url, running = false;
function spawn() {
  worker?.terminate();
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => handlers[data.type](data);
  worker.onerror = (e) => fail(`Worker failed: ${e.message || 'could not load'}`, true);
}
const busy = (on) => { running = on; $('synth').disabled = on; $('go').disabled = on || !$('file').files.length; };
function fail(message, restart) {
  $('error').textContent = message;
  $('status').textContent = 'Stopped';
  report = `ERROR ${message}\n${navigator.userAgent}`;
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
let info = {}, gpu = '';
const handlers = {
  status: (d) => { $('status').textContent = d.text; },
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
    report = [...times, ...mem].map((r) => r.join(': ')).join('\n') + `\n${navigator.userAgent}`;
    if (url) URL.revokeObjectURL(url);
    url = null;
    $('download').replaceChildren();
    if (d.tiff) {
      url = URL.createObjectURL(d.tiff);
      const a = Object.assign(document.createElement('a'), { href: url, download: 'pocket-darkroom.tif', textContent: `Save TIFF (${mb(d.tiff.size)})` });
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
  worker.postMessage({ film: $('film').value, ev: Number($('ev').value), save: on('save'),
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
