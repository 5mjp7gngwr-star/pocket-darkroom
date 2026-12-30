"""What the page asks of spektrafilm: its settings, and a developed photo."""
import dataclasses
import io
import json
import typing

import numpy as np
from PIL import Image

import bw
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
    if bw.has(film):
        params = bw.equal(digest_params(bw.no_filters(bw.params(film, paper))), film)
    else:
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


def settings(film, paper, changes, size=None):
    params = defaults(film, paper)
    for path, value in changes.items():
        _set(params, path, value)
    if size and bw.has(film):
        params = bw.make_up(params, *size)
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


def develop(photo, film, paper, changes, tick, opened, sink, pulse=lambda: None):
    """Hands the picture to sink in 8-bit strips, cut to 8 bits the way spektrafilm's own file writer does."""
    frame, photo.frame, photo.part, photo.flat = photo.frame, None, None, None
    params = settings(film, paper, json.loads(changes), (frame.h, frame.w))

    _samples.clear()
    strips.pulse = pulse

    def eight(y, strip):
        if bw.has(film):
            strip = bw.grey(strip)
        rgb = (np.clip(strip, 0, 1) * 255.0).astype(np.uint8)
        _samples.append(rgb[-y % EVERY[0]::EVERY[0], ::EVERY[1]].copy())
        sink(y, rgb.reshape(-1).data)

    times = strips.process(params, frame, eight, tick, opened)
    return json.dumps(times)


# ---- the preview, read back from the finished file ----------------------------------

EVERY = 17, 13  # rows and columns between the pixels kept to check the file with
_samples = []


def _turn(a, o):
    """The picture upright, for an EXIF orientation. A view, not a copy."""
    if o > 4:
        a = a.swapaxes(0, 1)
    return a[::-1 if o in (3, 4, 7, 8) else 1, ::-1 if o in (2, 3, 6, 7) else 1]


def _turn_back(a, o):
    return _turn(a, {6: 8, 8: 6}.get(o, o))


def _rgba(a):
    out = np.full((*a.shape[:2], 4), 255, np.uint8)
    out[..., :3] = a
    return out.reshape(-1).data


def read_back(data, orientation, longest, crop):
    """Open the finished file and return a small copy and the centre, both
    upright, and how far areas of the file are from the developed picture on average."""
    del strips.spare[-2:]  # make room; the next photo claims it again
    image = Image.open(io.BytesIO(data.to_py()))
    tag = image.getexif().get(274, 1)
    if tag != orientation:
        raise ValueError(f"the file says orientation {tag}, the photo {orientation}")
    image.load()
    turned = image.format == "TIFF"  # Pillow turns TIFF files upright itself, and leaves JPEG files
    k = min(1, longest / max(image.size))
    small = np.asarray(image.resize([max(1, round(n * k)) for n in image.size], Image.Resampling.HAMMING))
    full = np.asarray(image)
    image = None
    upright, stored = (full, _turn_back(full, orientation)) if turned else (_turn(full, orientation), full)
    small = small if turned else _turn(small, orientation)
    want = np.concatenate(_samples).astype(np.int16)
    # Averaged over areas of 8 x 8 samples: JPEG blurs coarse grain, which is
    # no fault, while a shift or swapped colours stay visible.
    off = np.double(stored[::EVERY[0], ::EVERY[1]] - want)
    for axis in 0, 1:
        starts = np.arange(0, off.shape[axis], 8)
        size = np.diff(np.append(starts, off.shape[axis]))
        off = np.add.reduceat(off, starts, axis) / size.reshape((-1, 1, 1) if axis == 0 else (1, -1, 1))
    difference = np.abs(off).mean()
    h, w = upright.shape[:2]
    ch, cw = min(crop, h), min(crop, w)
    centre = upright[(h - ch) // 2:(h - ch) // 2 + ch, (w - cw) // 2:(w - cw) // 2 + cw]
    return [_rgba(small), small.shape[1], small.shape[0], _rgba(centre), cw, ch, float(difference)]
