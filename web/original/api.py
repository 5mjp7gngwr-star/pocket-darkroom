"""What the page asks of spektrafilm: its settings, and a developed photo."""
import dataclasses
import json
import typing

import numpy as np

import strips
from spektrafilm.runtime.params_builder import digest_params, init_params

_SPACES = ["sRGB", "DCI-P3", "Display P3", "Adobe RGB (1998)", "ITU-R BT.2020", "ProPhoto RGB", "ACES2065-1"]
# Allowed words, as listed by spektrafilm's own interface.
CHOICES = {
    "filter_family": ["glimmerglass", "black_pro_mist", "pro_mist", "cinebloom"],
    "auto_exposure_method": ["center_weighted", "matrix", "multi_zone", "partial", "highlight_weighted", "median", "average"],
    "illuminant": ["TH-KG3", "TH-KG3-L", "D50", "D55", "D65", "T", "K75P"],
    "rgb_to_raw_method": ["hanatos2025", "mallett2019"],
    "input_color_space": _SPACES, "output_color_space": _SPACES,
}
# Not offered: these inspect the program's insides instead of changing the photo.
HIDDEN = {"film", "print", "taps", "debug.print_timings"}


def defaults(film, paper):
    """spektrafilm's settings for this film and paper, as its own interface sets them."""
    params = digest_params(init_params(film, paper))
    params.io.scan_film = bool(params.film.is_positive)  # slide film is scanned, not printed
    return params


def _plain(v):
    return [_plain(x) for x in v] if isinstance(v, (list, tuple)) else v.item() if isinstance(v, np.generic) else v


def _walk(node, path=""):
    hints = typing.get_type_hints(type(node))
    for f in dataclasses.fields(node):
        name, value = path + f.name, getattr(node, f.name)
        if name in HIDDEN:
            continue
        if dataclasses.is_dataclass(value):
            yield from _walk(value, name + ".")
            continue
        words = CHOICES.get(f.name)
        if typing.get_origin(hints[f.name]) is typing.Literal:
            words = list(typing.get_args(hints[f.name]))
        yield {"path": name, "value": _plain(value), "choices": words}


def describe(film, paper):
    return json.dumps(list(_walk(defaults(film, paper))))


def _set(node, path, value):
    head, _, rest = path.partition(".")
    if rest:
        value = _set(getattr(node, head), rest, value)
    old = getattr(node, head)
    if isinstance(value, list):
        value = tuple(value)
    elif isinstance(old, int) and not isinstance(old, bool):
        value = int(value)
    if type(node).__dataclass_params__.frozen:
        return dataclasses.replace(node, **{head: value})
    setattr(node, head, value)
    return node


def settings(film, paper, changes):
    params = defaults(film, paper)
    for path, value in changes.items():
        _set(params, path, value)
    return digest_params(params, apply_stocks_specifics=False)  # as the interface does for later changes


class Photo:
    """The linear photo, filled strip by strip."""

    def __init__(self, h, w):
        strips.reserve(h, w)
        self.frame = strips.Frame(h, w)
        self.rows = self.frame.n
        self.part = np.empty((self.rows, w, 3), np.float32)
        self.flat = self.part.reshape(-1).data

    def put(self, y, n):
        self.frame[slice(y, y + n)] = self.part[:n]


def develop(photo, film, paper, changes, tick, opened, sink):
    """Hands the picture to sink in 8-bit strips, cut to 8 bits the way spektrafilm's own file writer does."""
    frame, photo.frame, photo.part, photo.flat = photo.frame, None, None, None
    params = settings(film, paper, json.loads(changes))

    def eight(y, strip):
        sink(y, (np.clip(strip, 0, 1) * 255.0).astype(np.uint8).reshape(-1).data)

    times = strips.process(params, frame, eight, tick, opened)
    return json.dumps(times)
