#!/usr/bin/env python3
"""Fit the sharpness of the black and white films to their makers' MTF charts.

    python3 tools/bw_sharpness.py      needs numpy and scipy, takes about a minute

Prints the values that tools/bw_profiles.py holds in OWN_SHARPNESS (it finds slightly other
ones that do as well, so that file keeps the ones that were tested). What is worked out here
is what both engines do to a faint line pattern, pixel by pixel; tests/black_white.py measures
the engines themselves. Fitted are 48 MP to the finest line on the chart that such pixels can
hold, and 12 MP to 36 cycles/mm, for the smallest worst error.
"""
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy.optimize import differential_evolution

root = Path(__file__).resolve().parent.parent
LINES = np.array([2.4, 3, 4, 5, 6.5, 8, 10, 13, 16, 20, 24, 30, 36, 43, 50, 60, 71, 85, 100, 112])
UM = 35000 / 8064, 35000 / 4032
TAIL = (.1633, .5360), (.6496, 1.5236), (.1870, 2.7684)  # spektrafilm's three Gaussians for its wide blurs
# Chart, first width of the halation (spektrafilm: still 65, cinema 50), and which part is wide.
FILMS = {"kodak_t_max_100": ("tmax100-mtf", 65, "by-products"), "kodak_double_x_5222": ("doublex-mtf", 50, "light"),
         "agfa_apx_400": ("apx400-mtf", 65, "light")}


def pixels(sigma, f, um):
    """What a blur of `sigma` pixels leaves of lines at f cycles/mm."""
    i = np.arange(-int(3 * sigma + .5), int(3 * sigma + .5) + 1)
    k = np.exp(-i * i / (2 * sigma * sigma))
    return (k / k.sum() * np.cos(2 * np.pi * np.outer(f * um / 1000, i))).sum(1)


def sampled(s):
    """As in web/original/bw.py and web/engine.js."""
    if s > 2:
        return s
    want, a, b = np.exp(-(np.pi * s / 2) ** 2 / 2), s, s + 1
    for _ in range(40):
        m = (a + b) / 2
        a, b = (m, b) if pixels(m, np.array([250.]), 1)[0] > want else (a, m)
    return b


def response(kind, first, p, f, um):
    core, by, size, tail, weight = p
    halo = sum(.5 ** k * np.exp(-2 * (np.pi * first * (k + 1) ** .5 * f / 1000) ** 2) for k in range(3)) / 1.75
    light, products = pixels(sampled(core / um), f, um), pixels(size / um, f, um)
    if kind == "light":
        light = (1 - weight) * light + weight * sum(a * pixels(sampled(tail * r / um), f, um) for a, r in TAIL)
    else:
        products = (1 - weight) * products + weight * sum(a * pixels(tail * r / um, f, um) for a, r in TAIL)
    return light * (1 + .015 * halo) / 1.015 * (1 - by * products) / (1 - by)


def fit(film):
    chart, first, kind = FILMS[film]
    x, y = np.loadtxt(root / f"sources/black-and-white/charts/{chart}.csv", delimiter=",", skiprows=1).T
    f = LINES[(LINES >= x[0]) & (LINES <= x[-1])]
    want = np.exp(np.interp(np.log(f), np.log(x), np.log(y / 100)))
    off = lambda p, um, m: 100 * (response(kind, first, p, f[m], um) / want[m] - 1)
    worst = lambda p: max(abs(off(p, um, m)).max() for um, m in zip(UM, (f > 0, f <= 36)))
    size, tail = ((3, 60), (5, 250)) if kind == "by-products" else ((18, 150), (1, 40))
    r = differential_evolution(worst, [(.5, 6), (0, .7), size, tail, (0, .9)], seed=1, tol=1e-9, maxiter=300, popsize=12)
    return film, kind, r


if __name__ == "__main__":
    with ProcessPoolExecutor() as ex:
        for film, kind, r in ex.map(fit, FILMS):
            core, by, size, tail, weight = r.x
            print(f"{film}: scatter {core:.4f} um, edge {by:.4f}, {size:.4f} um; {kind} also {tail:.4f} um, weight {weight:.4f}; at most {r.fun:.2f}% off")
