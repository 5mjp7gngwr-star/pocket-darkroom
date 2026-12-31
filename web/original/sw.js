// Keeps Original mode on the device, apart from the app's own files so that the
// app stays small. Works like ../sw.js; the list is written by tools/precache.py.
/*FILES*/const FILES = {"app": {"original/THIRD_PARTY.txt": "65e92e787d277f4e", "original/api.py": "7415735d0c639c43", "original/bw.json": "77c4a98792944162", "original/bw.py": "f2fda10449810603", "original/compare.js": "a260c0997ce648a9", "original/decode-worker.js": "33c596e8424f084e", "original/engine/libraries.zip": "66653ce03ebe46b9", "original/engine/pyodide-lock.json": "5dc2fc119108bc14", "original/engine/pyodide.asm.mjs": "22514b8be6980e28", "original/engine/pyodide.asm.wasm": "e14d49ceca9b4a0e", "original/engine/pyodide.mjs": "1bb8cc14f9405aaa", "original/engine/python_stdlib.zip": "2bd3394a145bfbbe", "original/engine/spektrafilm.zip": "dac506142845d915", "original/engine/stocks.json": "1dff093420af26f6", "original/helpers.so": "8af5bdbe89f5f72e", "original/index.html": "81e5e6098aebd6ed", "original/page.js": "96a124c443cceb29", "original/standins.py": "11d709c5834d39c4", "original/strips.py": "3a6a590623a6edfb", "original/worker.js": "9884a57ce8c5bfac", "lab.js": "72c31e5c4df5c23a", "output.js": "2cac41c7ab0ff5db", "stop.js": "89cce2b3968b2029", "private.js": "733aabf342b2abc4", "pkg/pd_engine.js": "758cb931f49f02ad", "pkg/pd_engine_bg.wasm": "948a350aa7e337c1", "NOTICE.txt": "ac5d5f1e1f260219", "LICENSE": "3972dc9744f6499f", "data/SPEKTRAFILM_LICENSE.txt": "76d629501783ae52"}};/*END*/
const STORE = 'pocket-darkroom-original', root = new URL('../', self.location).href;
const all = FILES.app;
const key = (path) => `${root}${path}?sha256=${all[path]}`;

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
self.addEventListener('install', (e) => e.waitUntil(store(Object.keys(FILES.app))));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const cache = await caches.open(STORE), keep = new Set(Object.keys(all).map(key));
  for (const r of await cache.keys()) if (!keep.has(r.url)) await cache.delete(r);
  await self.clients.claim();
})()));
self.addEventListener('message', (e) => {
  if (e.data === 'activate') self.skipWaiting();
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || !u.href.startsWith(root)) return;
  const path = decodeURIComponent(u.origin + u.pathname).slice(root.length).replace(/\/$/, '/index.html');
  if (!all[path]) return;
  e.respondWith(caches.open(STORE).then((c) => c.match(key(path))).then((r) => r ?? fetch(e.request)));
});
