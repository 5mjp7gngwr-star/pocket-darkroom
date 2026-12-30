// The cases of original.py in Pyodide, with the files the page uses.
//   node original-phone.mjs DIR [i/n]
import fs from 'node:fs';
import path from 'node:path';
const [out, part = '0/1'] = process.argv.slice(2), [share, of] = part.split('/').map(Number);
const web = path.resolve(import.meta.dirname, '../web/original'), LIB = '/lib/python3.14/site-packages', HOME = '/home/pyodide';
const read = (f) => new Uint8Array(fs.readFileSync(f));
const { loadPyodide } = await import(`${web}/engine/pyodide.mjs`);
const py = await loadPyodide({ indexURL: `${web}/engine/` });
for (const f of ['libraries', 'spektrafilm']) py.unpackArchive(read(`${web}/engine/${f}.zip`), 'zip', { extractDir: LIB });
for (const f of ['standins.py', 'strips.py', 'bw.py', 'bw.json', 'api.py', 'helpers.so']) py.FS.writeFile(`${HOME}/${f}`, read(`${web}/${f}`));
await py.runPythonAsync(`
import warnings; warnings.simplefilter("ignore")
import standins; standins.install("${HOME}/helpers.so")
import api, numpy as np, json`);
if (share === 0) {
  const src = fs.readFileSync(path.join(import.meta.dirname, 'original.py'), 'utf8');
  py.FS.writeFile('/tmp/in.npz', read(`${out}/helpers-in.npz`));
  const funcs = src.slice(src.indexOf('def helpers(i)'), src.indexOf('if what == "desktop"'));
  await py.runPythonAsync(`${funcs}
np.savez("/tmp/out.npz", **helpers(np.load("/tmp/in.npz")))
_draws = json.dumps(draws())`);
  fs.writeFileSync(`${out}/helpers-phone.npz`, py.FS.readFile('/tmp/out.npz'));
  fs.writeFileSync(`${out}/draws-phone.json`, py.globals.get('_draws'));
}
py.FS.writeFile('/tmp/scene.f32', read(`${out}/scene.f32`));
py.runPython(`
def run(film, paper, changes):
    im = np.fromfile("/tmp/scene.f32", np.float32).reshape(300, 452, 3)
    p = api.Photo(300, 452)
    for y in range(0, 300, p.rows):
        s = im[y:y + p.rows]; p.part[:len(s)] = s; p.put(y, len(s))
    parts = []
    api.develop(p, film, paper, changes, lambda *_: None, lambda *_: None, lambda y, s: parts.append(bytes(s)))
    open("/tmp/out.u8", "wb").write(b"".join(parts))`);
const run = py.globals.get('run');
for (const c of JSON.parse(fs.readFileSync(`${out}/cases.json`, 'utf8')).filter((_, i) => i % of === share)) {
  run(c.film, c.paper, JSON.stringify(c.changes));
  fs.writeFileSync(`${out}/${c.id}.phone.u8`, py.FS.readFile('/tmp/out.u8'));
}
