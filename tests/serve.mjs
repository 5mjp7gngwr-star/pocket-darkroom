// Serves the repository the way GitHub Pages does, under /pocket-darkroom/.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
export const base = '/pocket-darkroom/';
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm', '.css': 'text/css', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
export function serve() {
  const missing = [];
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    const f = path.join(root, u.slice(base.length), u.endsWith('/') ? 'index.html' : '');
    if (!u.startsWith(base) || !fs.existsSync(f)) { if (u !== '/favicon.ico') missing.push(u); r.statusCode = 404; r.end(); return; }
    r.setHeader('Content-Type', TYPES[path.extname(f)] ?? 'application/octet-stream');
    fs.createReadStream(f).pipe(r);
  }).listen(0);
  return { server, missing, url: `http://localhost:${server.address().port}${base}` };
}
/** Collects requests that would leave the device. */
export function watch(context) {
  const outside = [];
  context.on('request', (r) => { if (!/^(http:\/\/localhost|blob:|data:)/.test(r.url())) outside.push(r.url()); });
  return outside;
}
export const GPU = { args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] };
export const IPHONE = { viewport: { width: 402, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
