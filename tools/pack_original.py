#!/usr/bin/env python3
"""Collect what Original mode runs on into web/original/engine/.

    python3 -I tools/pack_original.py PYODIDE_DIR WHEEL_DIR SPEKTRAFILM_CLONE

PYODIDE_DIR        the unpacked full Pyodide 314.0.8 release from GitHub
WHEEL_DIR          colour_science 0.4.7 and opt_einsum 3.4.0 from PyPI
SPEKTRAFILM_CLONE  a git clone of spektrafilm at the commit below

Files are copied byte for byte; tests, documentation, fonts and headers of the
libraries are left out. spektrafilm itself is packed whole and each file is
checked against the hash git has for it.
"""
import hashlib, json, re, subprocess, sys, zipfile
from pathlib import Path

COMMIT = "3bb2c2d2801ff68b92019cf1dbcbb133d60832bc"  # version 0.3.4
LIBRARIES = ["numpy", "scipy", "scikit-image", "matplotlib", "pillow", "typing-extensions", "python-dateutil", "six", "pyparsing",
             "packaging", "kiwisolver", "cycler", "lazy-loader"]
CORE = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "pyodide-lock.json", "python_stdlib.zip"]
WHEELS = {"colour_science-0.4.7-py3-none-any.whl", "opt_einsum-3.4.0-py3-none-any.whl"}
LEAVE_OUT = re.compile(r"(^|/)(tests|htmlcov)/|^(skimage/data|matplotlib/mpl-data/(fonts|images|sample_data))/.*(?<!\.py)$|\.(h|hpp|pxd|pyx|c|cpp|a|ipynb)$")
KEEP = re.compile(r"LICEN|COPYING", re.I)

pyodide, wheels, clone = map(Path, sys.argv[1:4])
out = Path(__file__).resolve().parent.parent / "web/original/engine"
out.mkdir(parents=True, exist_ok=True)
lock = json.loads((pyodide / "pyodide-lock.json").read_text())["packages"]


def add(z, name, data):
    i = zipfile.ZipInfo(name)  # fixed date: the same input gives the same file
    i.compress_type = zipfile.ZIP_DEFLATED
    z.writestr(i, data, compresslevel=9)


for n in CORE:
    (out / n).write_bytes((pyodide / n).read_bytes())

licences = [("Pyodide 314.0.8", "https://github.com/pyodide/pyodide, MPL-2.0. Unmodified; includes CPython 3.14 (PSF licence).", [])]
with zipfile.ZipFile(out / "libraries.zip", "w") as z:
    files = []
    for n in LIBRARIES:
        f = pyodide / lock[n]["file_name"]
        assert hashlib.sha256(f.read_bytes()).hexdigest() == lock[n]["sha256"], n
        files.append(f)
    for f in files + [wheels / w for w in sorted(WHEELS)]:
        w = zipfile.ZipFile(f)
        texts, meta = [], ""
        for i in sorted(w.namelist()):
            if i.endswith("/"):
                continue
            data = w.read(i)
            if KEEP.search(Path(i).name) and not i.endswith(".py"):
                texts.append((i, data.decode("utf-8", "replace")))
            elif LEAVE_OUT.search(i):
                continue
            elif i.endswith(".dist-info/METADATA"):
                meta = data.decode().split("\n\n")[0]
            add(z, i, data)
        get = lambda k: (re.findall(rf"^{k}: (.*)$", meta, re.M) or [""])[0]
        licences.append((f"{get('Name')} {get('Version')}", get("License-Expression") or get("Home-page"), texts))

blobs = dict(reversed(l.split("\t")[0].split()[2:3] + [l.split("\t")[1]]) for l in subprocess.run(
    ["git", "-C", str(clone), "ls-tree", "-r", COMMIT, "src/spektrafilm"], capture_output=True, text=True, check=True).stdout.splitlines())
with zipfile.ZipFile(out / "spektrafilm.zip", "w") as z:
    for path, blob in sorted(blobs.items()):
        data = (clone / path).read_bytes()
        assert hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest() == blob, f"{path} differs from version 0.3.4"
        add(z, path.removeprefix("src/"), data)
    for n in ("LICENSE", "SPEKTRAFILM_LICENSE.txt"):
        add(z, f"spektrafilm/{n}", (clone / n).read_bytes())

stocks = {"films": [], "papers": []}
source = (clone / "src/spektrafilm/model/stocks.py").read_text()
for kind, body in zip(stocks, source.split("class PrintPapers")):
    for stock in re.findall(r"= '(\w+)'", body):
        i = json.loads((clone / f"src/spektrafilm/data/profiles/{stock}.json").read_text())["info"]
        stocks[kind].append({"id": stock, "name": i["name"], "slide": i["type"] == "positive" and kind == "films", "paper": i.get("target_print")})
(out / "stocks.json").write_text(json.dumps(stocks, indent=1))

text = ["Libraries used by Original mode, unmodified apart from the tests, documentation and headers left out.\n"]
for name, note, texts in licences:
    text.append(f"{'=' * 78}\n{name}\n{note}\n")
    text += [f"--- {n}\n\n{t}\n" for n, t in texts]
(out.parent / "THIRD_PARTY.txt").write_text("\n".join(text))
print(len(blobs), "spektrafilm files match", COMMIT[:7], "|", len(stocks["films"]), "films", len(stocks["papers"]), "papers")
for f in sorted(out.iterdir()):
    print(f"{f.stat().st_size / 1e6:7.2f} MB  {f.name}")
