#!/usr/bin/env python3
"""Prepare the black and white profiles: python3 tools/bw_profiles.py [--check]

Reads the unmodified profiles in sources/black-and-white and writes
    web/data/profiles/*.json   one channel, for the fast engine
    web/original/bw.json       the same three, for the Python program (bw.py there
                               spreads the one channel over the three it needs)
Every change to the data is in this file, and listed in web/data/CHANGELOG.txt.
"""
import csv, json, math, sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src, web = root / "sources/black-and-white", root / "web"
PAPER = "ilford_mgrc_deluxe_grade2"

# Mean area of a grain in the fast engine, in square micrometres. Set so that the
# grain measures the published RMS the way Kodak does it; `tests/black_white.py` measures it.
GRAIN = {"kodak_trix400_d76_8min": 0.349, "ilford_hp5_plus": 0.423,
         "kodak_t_max_100": 0.0983, "kodak_double_x_5222": 0.3445, "agfa_apx_400": 0.272,
         "fujifilm_neopan_100_acros_ii": 0.0893}
NOTES = {
    "kodak_trix400_d76_8min": "Kodak publishes RMS granularity 17 (F-4017).",
    "ilford_hp5_plus": "An estimate: Ilford publishes no granularity, so this is Tri-X's.",
    "kodak_t_max_100": "Kodak publishes RMS granularity 8 (F-4016).",
    "kodak_double_x_5222": "Kodak publishes RMS granularity 14 (H-1-5222).",
    "agfa_apx_400": "Agfa publishes RMS granularity 14.0 (APX 400 data sheet, 1995).",
    "fujifilm_neopan_100_acros_ii": "Fujifilm publishes RMS granularity 7 (AF3-0258E).",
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

# The others are fitted to their own charts by tools/bw_sharpness.py. Their light also has a
# wider part (Double-X, APX 400), or their by-products do (T-Max): one width cannot follow
# those charts. "edge" is what EDGE is above.
OWN_SHARPNESS = {
    "kodak_t_max_100": ("Fitted to Kodak's MTF chart (F-4016).",
                        dict(scatter_um=2.4532, edge=.3996, edge_um=3.7863, edge_tail_um=41.294, edge_tail_weight=.2255)),
    "kodak_double_x_5222": ("Fitted to Kodak's MTF chart (H-1-5222, 2022).",
                            dict(scatter_um=2.8961, scatter_tail_um=4.4417, scatter_tail_weight=.7144, edge=.2175, edge_um=99.2355)),
    "agfa_apx_400": ("Fitted to Agfa's MTF chart (APX 400 data sheet, 1995).",
                     dict(scatter_um=2.965, scatter_tail_um=4.875, scatter_tail_weight=.5934, edge=.1133, edge_um=80.24)),
}
# Fujifilm publishes no MTF chart. The resolving power it gives, 60 and 200 lines/mm, is nearly
# that of T-Max 100, 63 and 200 (F-4016).
OWN_SHARPNESS["fujifilm_neopan_100_acros_ii"] = ("An estimate: Fujifilm publishes no MTF, so this is T-Max 100's.", OWN_SHARPNESS["kodak_t_max_100"][1])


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


def read(name):
    """Points read from a maker's chart by tools/bw_charts.py."""
    with open(src / f"charts/{name}.csv") as f:
        return [[float(v) for v in r] for r in list(csv.reader(f))[1:]]


def at(points, x):
    """Between two points of a chart; at most half a step beyond its ends."""
    k = next((i for i, p in enumerate(points) if p[0] >= x), len(points) - 1)
    (a, b), (c, d) = points[max(k - 1, 0)], points[k]
    return d if x >= c or k == 0 else b + (d - b) * (x - a) / (c - a)


def flx(p, stock_name):
    """A profile from FLX Film Lab: three identical columns become one."""
    d = p["data"]
    third = lambda rows: all(abs(v - 1 / 3) < 1e-12 for r in rows for v in r)
    assert third(d["channel_density"])
    d["channel_density"] = [[1.0] for _ in d["channel_density"]]
    d["base_density"] = [[v] for v in d["base_density"]]
    for k in ("log_sensitivity", "density_curves"):
        d[k] = one(d[k])
    d["density_curves_layers"] = [one(r) for r in d["density_curves_layers"]]
    m = d["density_curves_model"]
    for k in ("centers", "amplitudes", "sigmas"):
        assert m[k][0] == m[k][1] == m[k][2]
        m[k] = m[k][:1]
    for k in ("hanatos2025_adaptation_window_params", "hanatos2025_adaptation_surface_params", "midscale_neutral_density"):
        assert d.pop(k) == []  # bw.py works out the last one
    p["info"]["name"], p["info"]["target_print"] = stock_name, PAPER


def curve(p, points, mid):
    """The maker's own curve with middle grey at `mid` on its exposure scale. Beyond the chart
    it goes on as steeply as it ends, for 0.8 log exposure, as FLX Film Lab does it."""
    d = p["data"]
    base, (end, top) = points[0][1], points[-1]
    near = [q for q in points if q[0] > end - .4]
    mx, my = (sum(q[i] for q in near) / len(near) for i in (0, 1))
    rise = sum((a - mx) * (b - my) for a, b in near) / sum((a - mx) ** 2 for a, _ in near)
    out = []
    for v in GRID:
        x = v + mid
        out.append(at(points, max(x, points[0][0])) - base if x <= end else top - base + rise * min(x - end, .8))
    assert all(b >= a for a, b in zip(out, out[1:]))
    # Which grains make up how much of the density stays as FLX Film Lab has it.
    parts = [[c[0] / max(sum(r[0] for r in rows), 1e-30) for c in rows] for rows in d["density_curves_layers"]]
    d["density_curves"] = [[round(v, 9)] for v in out]
    d["density_curves_layers"] = [[[round(v * s, 12)] for s in q] for v, q in zip(out, parts)]
    d["base_density"] = [[round(base, 6)] for _ in d["base_density"]]


def sensitivity(p, points, level):
    """The maker's own curve. `level` makes an 18% grey expose 1, as spektrafilm has it
    (its rgb_to_raw_hanatos2025 in daylight D55)."""
    d = p["data"]
    first, last = points[0][0] - .5, points[-1][0] + .5
    d["log_sensitivity"] = [[round(at(points, w) + level, 9) if first <= w <= last else None] for w in d["wavelengths"]]


def even(points, half=.06):
    """A curve traced off a picture, evened out: a parabola through what is within `half`."""
    out = []
    for x, _ in points:
        q = [(a - x, b) for a, b in points if abs(a - x) <= half]
        s = [sum(a ** k for a, _ in q) for k in range(5)]
        t = [sum(b * a ** k for a, b in q) for k in range(3)]
        det = lambda m: (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
                         + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))
        m = [[s[0], s[1], s[2]], [s[1], s[2], s[3]], [s[2], s[3], s[4]]]
        out.append([x, det([[t[i], *m[i][1:]] for i in range(3)]) / det(m)])
    for a, b in zip(out, out[1:]):
        b[1] = max(b[1], a[1])
    return out


def speed_point(points):
    k = next(i for i, q in enumerate(points) if q[1] - points[0][1] >= .1)
    (a, b), (c, d) = points[k - 1], points[k]
    return a + (c - a) * (points[0][1] + .1 - b) / (d - b)


def tmax(p):
    """Kodak recommends 6.5 minutes and prints 6 and 7.5: between them at each exposure, by
    the logarithm of the time. Worked out this way from 6 and 10, 7.5 minutes is 1.2% off."""
    flx(p, "Kodak T-Max 100")
    short, long = read("tmax100-d76-6min"), read("tmax100-d76-7.5min")
    k = math.log(6.5 / 6) / math.log(7.5 / 6)
    steps = [short[0][0] + (short[-1][0] - short[0][0]) * i / 400 for i in range(401)]
    points = [[x, at(short, x) * (1 - k) + at(long, x) * k] for x in steps]
    curve(p, points, speed_point(points) - SPEED)
    sensitivity(p, read("tmax100-sensitivity-d0.3"), LEVEL["kodak_t_max_100"])
    p["info"]["log_sensitivity_density_over_min"] = 0.3
    p["data"]["development_time"] = [6.5]
    return ("film curve replaced by one between those Kodak prints for 6 and 7.5 minutes; colour sensitivity "
            "replaced by the one Kodak prints for density 0.3, which agrees better with its filter factors")


def doublex(p):
    """Middle grey is where Kodak's exposure table puts it: 10 / EI 250 lux-seconds."""
    flx(p, "Kodak Double-X 5222")
    curve(p, even(read("doublex-d96-6.5min")), math.log10(10 / 250))
    sensitivity(p, read("doublex-sensitivity-d0.3"), LEVEL["kodak_double_x_5222"])
    p["info"]["log_sensitivity_density_over_min"] = 0.3
    p["data"]["development_time"] = [6.5]
    return ("film curve (6.5 minutes) read again from Kodak's chart; colour sensitivity replaced by the one "
            "Kodak prints for density 0.3, which reaches further")


def apx(p):
    flx(p, "Agfa APX 400")
    p["data"]["development_time"] = [6.0]
    return "nothing but the form"


def acros(p):
    flx(p, "Fujifilm Neopan 100 Acros II")
    points = even(read("acros2-microfine-10min"))
    curve(p, points, speed_point(points) - SPEED)
    sensitivity(p, read("acros2-sensitivity"), LEVEL["fujifilm_neopan_100_acros_ii"])
    p["data"]["development_time"] = [10.0]
    return "film curve (Microfine, 10 minutes) and colour sensitivity read again from Fujifilm's charts"


LEVEL = {"kodak_t_max_100": -2.083429, "kodak_double_x_5222": -2.714506, "fujifilm_neopan_100_acros_ii": -1.449297}

# spektrafilm's own exposure steps; the profiles from Negs give them to ten decimals.
GRID = json.loads((web / "data/profiles/kodak_portra_400.json").read_text())["data"]["log_exposure"]
out, stale = {}, False
for path, change in (("negs/kodak_trix400_d76_8min", trix), ("negs/ilford_hp5_plus", hp5), ("flx-film-lab/kodak_t_max_100", tmax),
                     ("flx-film-lab/kodak_double_x_5222", doublex), ("flx-film-lab/agfa_apx_400", apx),
                     ("flx-film-lab/fujifilm_neopan_100_acros_ii", acros), (f"negs/{PAPER}", paper)):
    p = json.loads((src / f"{path}.json").read_text())
    note = change(p)
    own = p["data"]["log_exposure"]
    assert len(own) == len(GRID) and max(abs(a - b) for a, b in zip(own, GRID)) < 1e-9
    p["data"]["log_exposure"] = GRID
    p["pocket_darkroom"] = p.get("pocket_darkroom", {}) | {"changes": f"Changed for Pocket Darkroom, December 2026: {note}. See CHANGELOG.txt."}
    stock = p["info"]["stock"]
    if stock in NOTES:
        p["pocket_darkroom"] |= {"grain_area_um2": GRAIN[stock], "grain_basis": NOTES[stock]}
    if stock in OWN_SHARPNESS:
        text, v = OWN_SHARPNESS[stock]
        v = dict(v, edge_gamma=round(v["edge"] / slope(p), 6))
        del v["edge"]
        p["pocket_darkroom"] |= v | {"sharpness_basis": text}
    elif stock in SHARPNESS:
        p["pocket_darkroom"] |= {"scatter_um": SCATTER_UM, "edge_gamma": round(EDGE / slope(p), 6), "edge_um": EDGE_UM,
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
