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
GRAIN = {"kodak_trix400_d76_8min": 0.349, "ilford_hp5_plus": 0.423}
NOTES = {
    "kodak_trix400_d76_8min": "Kodak publishes RMS granularity 17 (F-4017).",
    "ilford_hp5_plus": "An estimate: Ilford publishes no granularity, so this is Tri-X's.",
}

# Sharpness, fitted by FLX Film Lab (tools/bake/bw_mtf.py, commit 84b2260) to the MTF
# chart of Tri-X in Kodak's F-4017: light scatters in the emulsion, which blurs, and
# development by-products hold back their surroundings, which sharpens edges.
# `tests/black_white.py` measures the result. EDGE is what the film's own by-products
# take off a faint detail at mid-grey: FLX's coupler gamma 0.27231 times the slope of
# its Tri-X curve, 0.60946. Divided by the slope of another curve it is that film's gamma.
SCATTER_UM, EDGE, EDGE_UM = 3.956830714776417, 0.1659643257477605, 45.78921954257854
SHARPNESS = {
    "kodak_trix400_d76_8min": "Fitted by FLX Film Lab to Kodak's MTF chart (F-4017).",
    "ilford_hp5_plus": "An estimate: Ilford publishes no MTF, so this is Tri-X's.",
}


def slope(p):
    """Of the film curve at mid-grey, in density per tenfold exposure."""
    x, y = p["data"]["log_exposure"], [r[0] for r in p["data"]["density_curves"]]
    i = next(i for i, v in enumerate(x) if v > 0)
    at = [(y[k + 1] - y[k - 1]) / (x[k + 1] - x[k - 1]) for k in (i - 1, i)]
    return at[0] + (at[1] - at[0]) * -x[i - 1] / (x[i] - x[i - 1])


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


SPEED = -1.007  # where FLX Film Lab puts the speed point, 0.10 above base, from mid-grey


def hp5(p):
    """The curve from Negs, the colour sensitivity from FLX Film Lab."""
    d = p["data"]
    # Only the first development time, 6.5 minutes: the others are estimates.
    assert d["development_time"][0] == d["default_development_time"] == 6.5
    d["development_time"] = [d.pop("default_development_time")]
    for k in ("approximate", "estimated_development_times"):  # spektrafilm knows no such fields
        del p["metadata"][k]
    assert d["density_curves_model"].pop("alphas") is None
    d["base_density"] = [r[:1] for r in d["base_density"]]
    d["density_curves"] = [r[:1] for r in d["density_curves"]]
    # Four grain layers become three, as for Tri-X.
    d["density_curves_layers"] = [[a[:1], b[:1], [c[0] + e[0]]] for a, b, c, e in d["density_curves_layers"]]
    m = d["density_curves_model"]
    m.update({k: m[k][:1] for k in ("centers", "amplitudes", "sigmas")})

    # Negs puts mid-grey elsewhere on the curve. Move it, so the exposure stays as it was with FLX.
    x, y = d["log_exposure"], [r[0] for r in d["density_curves"]]
    n = next(i for i, v in enumerate(y) if v - y[0] >= .1)
    move = SPEED - (x[n - 1] + (x[n] - x[n - 1]) * (y[0] + .1 - y[n - 1]) / (y[n] - y[n - 1]))

    def moved(column):
        out = []
        for v in GRID:
            at = (v - move - x[0]) / (x[-1] - x[0]) * (len(x) - 1)
            k = min(max(int(at), 0), len(x) - 2)
            t = min(max(at - k, 0), 1)  # below the first step there is no density yet
            out.append(round(column[k] * (1 - t) + column[k + 1] * t, 9))
        return out
    d["density_curves"] = [[v] for v in moved(y)]
    d["density_curves_layers"] = [[[a], [b], [c]] for a, b, c in zip(*(moved([r[i][0] for r in d["density_curves_layers"]]) for i in range(3)))]
    assert max(abs(a - b) for a, b in zip(x, GRID)) < 1e-6  # given to six decimals
    d["log_exposure"] = GRID
    m["centers"] = [[round(c + move, 6) for c in m["centers"][0]]]

    flx = json.loads((src / "flx-film-lab/ilford_hp5_plus.json").read_text())
    assert flx["data"]["wavelengths"] == d["wavelengths"]
    d["log_sensitivity"] = one(flx["data"]["log_sensitivity"])
    p["pocket_darkroom"] = {"log_sensitivity_from": {k: flx["metadata"][k] for k in ("copyright", "license", "citation", "datasource")}}
    return (f"only the 6.5 minute curve, moved by {move:+.4f} log exposure so that the speed point is {-SPEED} below mid-grey; "
            "grain layers 3 and 4 joined; colour sensitivity replaced by that of FLX Film Lab, three identical columns made one")


# spektrafilm's own exposure steps; the profiles from Negs give them to ten decimals.
GRID = json.loads((web / "data/profiles/kodak_portra_400.json").read_text())["data"]["log_exposure"]
out, stale = {}, False
for path, change in (("negs/kodak_trix400_d76_8min", trix), ("negs/ilford_hp5_plus", hp5), (f"negs/{PAPER}", paper)):
    p = json.loads((src / f"{path}.json").read_text())
    note = change(p)
    own = p["data"]["log_exposure"]
    assert len(own) == len(GRID) and max(abs(a - b) for a, b in zip(own, GRID)) < 1e-9
    p["data"]["log_exposure"] = GRID
    p["pocket_darkroom"] = p.get("pocket_darkroom", {}) | {"changes": f"Changed for Pocket Darkroom, December 2026: {note}. See CHANGELOG.txt."}
    stock = p["info"]["stock"]
    if stock in NOTES:
        p["pocket_darkroom"] |= {"grain_area_um2": GRAIN[stock], "grain_basis": NOTES[stock],
                                 "scatter_um": SCATTER_UM, "edge_gamma": round(EDGE / slope(p), 6), "edge_um": EDGE_UM,
                                 "sharpness_basis": SHARPNESS[stock]}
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
