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
import math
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
    # Spectral fits these films do not have.
    p.settings.apply_hanatos2025_adaptation_window = False
    for part in (r.halation, r.grain):  # every per-colour setting takes the first one's value
        for f in dataclasses.fields(part):
            v = getattr(part, f.name)
            if isinstance(v, tuple) and len(v) == 3 and f.name != "particle_scale_layers":
                setattr(part, f.name, (v[0],) * 3)
    own = _stocks()[film]["pocket_darkroom"]
    # One layer scatters light one way.
    r.halation.scatter_core_um = (own["scatter_um"],) * 3
    r.halation.scatter_tail_um = (own.get("scatter_tail_um", 0.0),) * 3
    r.halation.scatter_tail_weight = (own.get("scatter_tail_weight", 0.0),) * 3
    # There are no couplers, but the by-products of development act the same within the
    # layer: they sharpen edges. Between the layers nothing passes; they are one.
    d = r.dir_couplers
    d.active = True
    d.gamma_samelayer_rgb = (own["edge_gamma"],) * 3
    d.gamma_interlayer_r_to_gb = d.gamma_interlayer_g_to_rb = d.gamma_interlayer_b_to_rg = (0.0, 0.0)
    d.diffusion_size_um = own["edge_um"]
    d.diffusion_tail_um, d.diffusion_tail_weight = own.get("edge_tail_um", 0.0), own.get("edge_tail_weight", 0.0)
    # Three layers each draw their own grain, which evens out: grains three times as large make up for it.
    r.grain.particle_area_um2 = 3 * own["grain_area_um2"]
    r.grain.blur_dye_clouds_um /= 3 ** .5  # this blur widens with the grains, which must not show
    return p


def no_filters(p):
    """There is no colour cast to correct, so no filter in the enlarger."""
    p.settings.neutral_print_filters_from_database = False
    p.enlarger.c_filter_neutral = p.enlarger.m_filter_neutral = p.enlarger.y_filter_neutral = 0.0
    return p


def sampled(s):
    """A blur narrower than about a pixel is too weak once it is worked out pixel by pixel.
    This is the width that blurs detail four pixels long as much as `s` pixels should.
    The same is in engine.js."""
    if not 0 < s <= 2:
        return s
    def left(v):
        k = [2 * math.exp(-i * i / (2 * v * v)) for i in range(1, int(3 * v + .5) + 1)]
        return (1 + sum(x * (0, -1, 0, 1)[i % 4] for i, x in enumerate(k))) / (1 + sum(k))
    want = math.exp(-(math.pi * s / 2) ** 2 / 2)
    a, b = s, s + 1
    for _ in range(40):
        m = (a + b) / 2
        a, b = (m, b) if left(m) > want else (a, m)
    return b


def make_up(p, height, width):
    """What depends on the size of a pixel. Kodak's figures are for the film itself."""
    um = p.camera.film_format_mm * 1000 / max(height, width)
    h = p.film_render.halation
    if h.scatter_spatial_scale > 0:
        h.scatter_core_um = tuple(sampled(v * h.scatter_spatial_scale / um) * um / h.scatter_spatial_scale for v in h.scatter_core_um)
    # Larger grains make up for the blur that follows. The same formula is in engine.js, `seen`.
    s = p.film_render.grain.blur * um
    if s > 0:  # what is left of the variance through a 48 um round opening
        q = 24 ** 2 / (2 * s * s)
        p.film_render.grain.particle_area_um2 /= 1 - i0e(q) - i1e(q)
    return p


def grey(rgb):
    """The same number for all three colours: rounding must not tint a pixel."""
    rgb[:] = np.median(rgb, axis=-1, keepdims=True)
    return rgb
