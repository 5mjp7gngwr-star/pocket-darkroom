"""Is Original's output still that of another version, byte for byte?

    python unchanged.py OLD_CHECKOUT      every colour film and paper, grain included, and the
                                          black and white films the other version has

Glare is random in spektrafilm itself, so it is off. Both versions run on this computer.
"""
import json, os, sys, warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
for n in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMBA_NUM_THREADS"):
    os.environ.setdefault(n, "1")
import numpy as np

warnings.simplefilter("ignore")
root = Path(__file__).resolve().parent.parent
END = "kodak_portra_endura"


def run(a):
    where, cases = a
    sys.path[:0] = [str(Path(where) / "web/original"), str(root / "tests")]
    import api
    from reference import scene
    im, out = scene(450, 300), []
    for film, paper, c in cases:
        photo, rows = api.Photo(*im.shape[:2]), []
        for y in range(0, len(im), photo.rows):
            strip = im[y:y + photo.rows]
            photo.part[:len(strip)] = strip
            photo.put(y, len(strip))
        api.develop(photo, film, paper, json.dumps({"print_render.glare.active": False, "camera.film_format_mm": 4., **c}), lambda *_: None, lambda *_: None, lambda y, d: rows.append(np.array(d)))
        out.append(np.concatenate(rows))
    return out, api.__file__


if __name__ == "__main__":
    s = json.loads((root / "web/original/engine/stocks.json").read_text())
    cases = [(f["id"], f["paper"] or END, {}) for f in s["films"]] + [("fujifilm_pro_400h", p["id"], {}) for p in s["papers"]]
    cases += [("kodak_gold_200", END, c) for c in ({"camera.exposure_compensation_ev": -1., "enlarger.print_exposure_compensation": False}, {"film_render.grain.particle_area_um2": .8}, {"film_render.halation.halation_amount": 5.})]
    gray = Path(sys.argv[1]) / "web/original/bw.json"
    for f, p in json.loads(gray.read_text()).items() if gray.exists() else ():
        if p["info"]["support"] == "film":
            cases += [(f, "ilford_mgrc_deluxe_grade2", {"camera.film_format_mm": mm, **c}) for mm, c in ((4., {}), (1.95, {}), (11., {}), (4., {"film_render.grain.active": False}), (4., {"film_render.halation.halation_amount": 5.}))]
    with ProcessPoolExecutor(4, max_tasks_per_child=1) as ex:
        jobs = [(str(w), cases[i::2]) for w in (Path(sys.argv[1]).resolve(), root) for i in (0, 1)]
        a0, a1, b0, b1 = ex.map(run, jobs)
    assert a0[1] != b0[1], "the same version twice"
    bad = 0
    for i in (0, 1):
        for c, x, y in zip(cases[i::2], (a0, a1)[i][0], (b0, b1)[i][0]):
            if not np.array_equal(x, y):
                bad += 1
                print("FAIL", c, "worst difference", np.abs(x.astype(int) - y).max())
    print("FAIL" if bad else "ok  ", f"Original: {len(cases) - bad} of {len(cases)} pictures identical to the earlier version, byte for byte ({len({c[0] for c in cases})} films, {len(s['papers'])} papers)")
    sys.exit(bad > 0)
