// Keeps the app on the device. Every file is stored under the hash of its
// contents and checked on arrival, so two versions can never be mixed.
// The list is written by tools/precache.py; `rest` follows in the background.
/*FILES*/const FILES = {"app": {"app-worker.js": "5b27c79e7329b8ca", "app.css": "9f6e50752c18d461", "app.js": "fd65d1bcb6bd2917", "camera.js": "eea3aedcedc72d15", "data/film/kodak_portra_400.bin": "f7ccb583e4d87927", "data/tables.bin": "899f4c0c297b8629", "data/tables.json": "c687ddb15d7600f9", "engine.js": "961d4cec972f5b64", "icons/180.png": "1c071b8c183fe9e8", "icons/192.png": "f1a54eace56b721f", "icons/512.png": "334ec48ef9bac80d", "index.html": "5e3021479ce6ef93", "lab.js": "72c31e5c4df5c23a", "manifest.webmanifest": "cd01fc4a366985e4", "original-files.json": "d6a853c58664a7e2", "original-worker.js": "7f5fbc07a3967bb6", "output.js": "2cac41c7ab0ff5db", "pkg/pd_engine.js": "758cb931f49f02ad", "pkg/pd_engine_bg.wasm": "77a31d543b2326a5", "private.js": "733aabf342b2abc4", "shaders/accumulate.wgsl": "ba81c5d716b7e48f", "shaders/blur.wgsl": "1bb000d0c8527e97", "shaders/crop.wgsl": "a054a6b4484ed102", "shaders/density.wgsl": "43c49b8eae0d4c0d", "shaders/dir_matmul.wgsl": "a2ba1d7999e2c047", "shaders/downsample.wgsl": "464a205e89df0b5d", "shaders/finish.wgsl": "b5dd7eabd30a4cfe", "shaders/front.wgsl": "55a67dbbbe24065f", "shaders/gamut.wgsl": "30723d5f3f2c9bc5", "shaders/glare_apply.wgsl": "9283c0c1bf66b794", "shaders/glare_gen.wgsl": "1fcbb8033e918804", "shaders/grain.wgsl": "92a39b7e4e1f5e9b", "shaders/gray.wgsl": "c3147e8686a03e96", "shaders/log10.wgsl": "43c843cfe77959cb", "shaders/print_spectral.wgsl": "07098e800ef44a4f", "shaders/rng.wgsl": "5298858f4a001942", "shaders/scan_spectral.wgsl": "fb1ee35f91b871e4", "shaders/upsample_add.wgsl": "603bc86175be67b4", "stop.js": "89cce2b3968b2029", "tables.js": "0eea609757c0f0a3", "with-original.js": "de2ca9ff44aa1568"}, "rest": {"LICENSE": "3972dc9744f6499f", "NOTICE.txt": "ac5d5f1e1f260219", "THIRD_PARTY.txt": "5a0fcf7b0d2efde3", "data/CHANGELOG.txt": "f5908e99ae9a1146", "data/SPEKTRAFILM_LICENSE.txt": "76d629501783ae52", "data/film/agfa_apx_400.bin": "579a142c86508858", "data/film/fujifilm_c200.bin": "67aa054368754d31", "data/film/fujifilm_neopan_100_acros_ii.bin": "f6675d7acb12c08a", "data/film/fujifilm_pro_400h.bin": "0774de906be02087", "data/film/fujifilm_provia_100f.bin": "b399183efe4f3515", "data/film/fujifilm_velvia_100.bin": "ad395121709441cf", "data/film/fujifilm_xtra_400.bin": "477c3a6e9f282bb9", "data/film/ilford_hp5_plus.bin": "0b149dc7d7d5e3a7", "data/film/kodak_double_x_5222.bin": "1affb4a9adeb4a27", "data/film/kodak_ektachrome_100.bin": "fb64cf1e6742b8fd", "data/film/kodak_ektar_100.bin": "0305f55043351c71", "data/film/kodak_gold_200.bin": "466d7b9c9c85e317", "data/film/kodak_kodachrome_64.bin": "3c0e29e42c07158f", "data/film/kodak_portra_160.bin": "e5e7dfcb49997210", "data/film/kodak_portra_800.bin": "c54e7398cfe12afe", "data/film/kodak_portra_800_push1.bin": "197ab85037451c3d", "data/film/kodak_portra_800_push2.bin": "586504763ee05914", "data/film/kodak_t_max_100.bin": "8b70a3ef09536172", "data/film/kodak_trix400_d76_8min.bin": "162324524cd29612", "data/film/kodak_ultramax_400.bin": "982c3bdabc729960", "data/film/kodak_verita_200d.bin": "bea3e3418c4d5ff2", "data/film/kodak_vision3_200t.bin": "e223c550e212840e", "data/film/kodak_vision3_250d.bin": "a8c54a177d223014", "data/film/kodak_vision3_500t.bin": "5f5adc8e291f0b90", "data/film/kodak_vision3_50d.bin": "0e7cad8978ffed44", "test-page.js": "a286ef428f8c16b8", "test-worker.js": "15f3722de7a6c1ac", "test.html": "28dff6c169257cd0"}, "original": {"original/THIRD_PARTY.txt": "65e92e787d277f4e", "original/api.py": "7415735d0c639c43", "original/bw.json": "77c4a98792944162", "original/bw.py": "f2fda10449810603", "original/compare.js": "a260c0997ce648a9", "original/decode-worker.js": "33c596e8424f084e", "original/engine/libraries.zip": "66653ce03ebe46b9", "original/engine/pyodide-lock.json": "5dc2fc119108bc14", "original/engine/pyodide.asm.mjs": "22514b8be6980e28", "original/engine/pyodide.asm.wasm": "e14d49ceca9b4a0e", "original/engine/pyodide.mjs": "1bb8cc14f9405aaa", "original/engine/python_stdlib.zip": "2bd3394a145bfbbe", "original/engine/spektrafilm.zip": "dac506142845d915", "original/engine/stocks.json": "1dff093420af26f6", "original/helpers.so": "8af5bdbe89f5f72e", "original/index.html": "81e5e6098aebd6ed", "original/page.js": "96a124c443cceb29", "original/standins.py": "11d709c5834d39c4", "original/strips.py": "3a6a590623a6edfb", "original/worker.js": "9884a57ce8c5bfac"}};/*END*/
const STORE = 'pocket-darkroom', ORIGINAL = 'pocket-darkroom-original', root = new URL('./', self.location).href;
const all = { ...FILES.app, ...FILES.rest };
// Original mode's files are stored by with-original.js, once it is chosen.
const key = (path) => `${root}${path}?sha256=${all[path] ?? FILES.original[path]}`;

async function store(paths) {
  const cache = await caches.open(STORE);
  for (const p of paths) {
    if (await cache.match(key(p))) continue;
    const r = await fetch(root + p, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    const body = await r.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!hash.startsWith(all[p])) throw new Error(`${p} is still being updated`);
    await cache.put(key(p), new Response(body, { headers: { 'Content-Type': r.headers.get('Content-Type') ?? 'application/octet-stream' } }));
  }
}
let filling = null;
const fill = () => (filling ??= store(Object.keys(all)).finally(() => { filling = null; }));

self.addEventListener('install', (e) => e.waitUntil(store(Object.keys(FILES.app))));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const cache = await caches.open(STORE), keep = new Set(Object.keys(all).map(key));
  for (const r of await cache.keys()) if (!keep.has(r.url)) await cache.delete(r);
  await self.clients.claim();
})()));
self.addEventListener('message', (e) => {
  if (e.data === 'activate') self.skipWaiting();
  if (e.data === 'store the rest') {
    e.waitUntil(fill().then(() => e.source.postMessage({ offline: true }), (x) => e.source.postMessage({ offline: x.message })));
  }
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || !u.href.startsWith(root)) return;
  const path = decodeURIComponent(u.origin + u.pathname).slice(root.length).replace(/^$|\/$/, '$&index.html');
  if (!all[path] && !FILES.original[path]) return;
  e.respondWith(caches.open(all[path] ? STORE : ORIGINAL).then((c) => c.match(key(path))).then((r) => r ?? fetch(e.request)));
});
