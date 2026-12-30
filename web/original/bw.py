"""Black and white film for spektrafilm 0.3.4, which only knows colour.

Not part of spektrafilm, whose files stay as they are. Its program always works
with three layers, one per colour. So the single layer of a black and white
film is given three times, each carrying a third of the density, and whatever
spektrafilm sets differently per colour is made equal. tests/black_white.py shows what
goes wrong without each of these settings.
"""
import copy
import dataclasses
import functools
import json
from pathlib import Path

import numpy as np
from scipy.special import i0e, i1e

from spektrafilm.profiles.io import _validate_profile, profile_from_dict
from spektrafilm.runtime.params_schema import RuntimePhotoParams


@functools.cache
def _stocks():
    return json.loads(Path(__file__).with_name("bw.json").read_text())


def has(stock):
    return stock in _stocks()


def _thrice(column):
    return np.repeat(np.array(column, float), 3, axis=1)


def profile(stock):
    """The one-channel profile, spread over three channels that add up to it."""
    p = copy.deepcopy(_stocks()[stock])
    d = p["data"]
    d["channel_density"] = _thrice(d["channel_density"]) / 3
    d["log_sensitivity"] = _thrice(d["log_sensitivity"])
    d["density_curves"] = _thrice(d["density_curves"])
    d["density_curves_layers"] = np.repeat(np.array(d["density_curves_layers"], float), 3, axis=2)
    d["base_density"] = base = np.array(d["base_density"], float)[:, 0]
    m = d["density_curves_model"]
    m.update({k: np.repeat(np.array(m[k], float), 3, axis=0) for k in ("centers", "amplitudes", "sigmas")})
    # What the film or paper shows for a middle grey. spektrafilm only checks that it is there.
    grey = np.interp(0, d["log_exposure"], d["density_curves"][:, 0])
    d["midscale_neutral_density"] = base + grey * d["channel_density"].sum(1)
    d.pop("development_time", None)  # already chosen; not known to 0.3.4
    p = profile_from_dict(p)
    _validate_profile(p, stock)
    return p


def params(film, paper):
    if not (has(film) and has(paper)):
        raise ValueError("black and white film and paper only go together")
    return RuntimePhotoParams(film=profile(film), print=profile(paper))


def equal(p, film):
    """After digest_params has set what spektrafilm sets for each colour film."""
    r = p.film_render
    r.dir_couplers.active = False  # these belong to colour development
    # Spectral fits these films do not have.
    p.settings.apply_hanatos2025_adaptation_window = False
    for part in (r.halation, r.grain):  # every per-colour setting takes the first one's value
        for f in dataclasses.fields(part):
            v = getattr(part, f.name)
            if isinstance(v, tuple) and len(v) == 3 and f.name != "particle_scale_layers":
                setattr(part, f.name, (v[0],) * 3)
    # Three layers each draw their own grain, which evens out: grains three times as large make up for it.
    r.grain.particle_area_um2 = 3 * _stocks()[film]["pocket_darkroom"]["grain_area_um2"]
    r.grain.blur_dye_clouds_um /= 3 ** .5  # this blur widens with the grains, which must not show
    return p


def no_filters(p):
    """There is no colour cast to correct, so no filter in the enlarger."""
    p.settings.neutral_print_filters_from_database = False
    p.enlarger.c_filter_neutral = p.enlarger.m_filter_neutral = p.enlarger.y_filter_neutral = 0.0
    return p


def make_up(p, height, width):
    """Kodak's figure is for the film itself: larger grains make up for the blur that
    follows, whose width is in pixels. The same formula is in engine.js, `seen`."""
    s = p.film_render.grain.blur * p.camera.film_format_mm * 1000 / max(height, width)
    if s > 0:  # what is left of the variance through a 48 um round opening
        q = 24 ** 2 / (2 * s * s)
        p.film_render.grain.particle_area_um2 /= 1 - i0e(q) - i1e(q)
    return p


def grey(rgb):
    """The same number for all three colours: rounding must not tint a pixel."""
    rgb[:] = np.median(rgb, axis=-1, keepdims=True)
    return rgb
