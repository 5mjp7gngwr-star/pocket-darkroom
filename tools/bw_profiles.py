#!/usr/bin/env python3
"""Prepare the black and white profiles: python3 tools/bw_profiles.py [--check]

Reads the unmodified profiles in sources/black-and-white and writes
    web/data/profiles/*.json   one channel, for the fast engine
    web/original/bw.json       the same three, for the Python program (bw.py there
                               spreads the one channel over the three it needs)
Every change to the data is in this file, and listed in web/data/CHANGELOG.txt.
"""
import json, sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src, web = root / "sources/black-and-white", root / "web"
PAPER = "ilford_mgrc_deluxe_grade2"

# Mean area of a grain in the fast engine, in square micrometres. Set so that the
# grain measures RMS 17 the way Kodak does it; `tests/black_white.py` measures it.
GRAIN = {"kodak_trix400_d76_8min": 0.349, "ilford_hp5_plus": 0.358}
NOTES = {
    "kodak_trix400_d76_8min": "Kodak publishes RMS granularity 17 (F-4017).",
    "ilford_hp5_plus": "An estimate: Ilford publishes no granularity, so this is Tri-X's.",
}


def one(rows):
    """The first of several identical columns, as a column."""
    for r in rows:
        assert all(v == r[0] for v in r), "the columns differ"
    return [[r[0]] for r in rows]


def trix(p):
    # Both engines draw grain in three layers; this profile has four. The two
    # slowest, neither of them measured, become one. Their sum is unchanged.
    d = p["data"]
    d["density_curves_layers"] = [[a, b, [c[0] + e[0]]] for a, b, c, e in d["density_curves_layers"]]
    p["info"]["name"] = "Kodak Tri-X 400"
    return "grain layers 3 and 4 joined, name shortened"


def paper(p):
    p["info"]["name"] = "Ilford Multigrade RC Deluxe"
    return "name shortened"


def hp5(p):
    d = p["data"]
    third = [sum(r) for r in d["channel_density"]]
    assert all(abs(v - 1) < 1e-12 for v in third)
    one(d["channel_density"])
    d["channel_density"] = [[1.0] for _ in third]
    for k in ("log_sensitivity", "density_curves"):
        d[k] = one(d[k])
    d["density_curves_layers"] = [one(r) for r in d["density_curves_layers"]]
    d["base_density"] = [[v] for v in d["base_density"]]
    m = d["density_curves_model"]
    for k in ("centers", "amplitudes", "sigmas"):
        assert m[k][0] == m[k][1] == m[k][2]
        m[k] = m[k][:1]
    p["info"]["target_print"] = PAPER
    return "three identical layers made one, printed on this app's Multigrade profile"


# spektrafilm's own exposure steps; the profiles from Negs give them to ten decimals.
GRID = json.loads((web / "data/profiles/kodak_portra_400.json").read_text())["data"]["log_exposure"]
out, stale = {}, False
for path, change in (("negs/kodak_trix400_d76_8min", trix), ("flx-film-lab/ilford_hp5_plus", hp5), (f"negs/{PAPER}", paper)):
    p = json.loads((src / f"{path}.json").read_text())
    own = p["data"]["log_exposure"]
    assert len(own) == len(GRID) and max(abs(a - b) for a, b in zip(own, GRID)) < 1e-9
    p["data"]["log_exposure"] = GRID
    p["pocket_darkroom"] = {"changes": f"Changed for Pocket Darkroom, December 2026: {change(p)}. See CHANGELOG.txt."}
    stock = p["info"]["stock"]
    if stock in NOTES:
        p["pocket_darkroom"] |= {"grain_area_um2": GRAIN[stock], "grain_basis": NOTES[stock]}
    out[stock] = p
files = {web / f"data/profiles/{k}.json": v for k, v in out.items()} | {web / "original/bw.json": out}
for path, v in files.items():
    text = json.dumps(v, separators=(",", ":"), allow_nan=False) + "\n"
    stale |= not path.exists() or path.read_text() != text
    if "--check" not in sys.argv:
        path.write_text(text)
        print(path.relative_to(root), f"{len(text) / 1e3:.0f} KB")
if "--check" in sys.argv:
    print("FAIL run tools/bw_profiles.py" if stale else "ok   black and white profiles follow from their sources")
    sys.exit(stale)
