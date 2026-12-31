"""A generated landscape as a DNG, to look at effects without using anyone's photo.

    python make_scene.py OUT.dng [WIDTH HEIGHT [ORIENTATION [FOCAL35]]]      4032 3024 1 24 by default

A lake at dusk: smooth sky, hills, fine branches, lit windows and lamps far brighter than white.
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

out, W, H, turned, focal = (sys.argv[1:] + [None] * 5)[:5]
W, H, turned, focal = int(W or 4032), int(H or 3024), int(turned or 1), int(focal or 24)


def mask(draw, scale=2):
    im = Image.new("L", (W // 2 * scale, H // 2 * scale), 0)
    draw(ImageDraw.Draw(im), im.width, im.height)
    return np.asarray(im.resize((W, H), Image.Resampling.LANCZOS), np.float32)[..., None] / 255


def scene():
    """Linear sRGB; 1 is white, lamps are brighter."""
    r = np.random.default_rng(4)
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    u, v = x / W, y / H
    mix = lambda a, b, t: a + (np.array(b, np.float32) - a) * t
    water = v > .62
    s = np.where(water, 1.24 - v, v)  # the lake mirrors the sky
    t = np.clip(s / .62, 0, 1)[..., None]
    im = mix(mix(np.array([.05, .10, .26], np.float32), [.35, .33, .42], np.clip(t * 1.6, 0, 1)), [1.1, .52, .20], np.clip(t * 2.2 - 1.2, 0, 1) ** 1.6)
    glow = np.exp(-(((u - .68) * W / H) ** 2 + (s - .56) ** 2) / .012)[..., None]
    im += glow * np.array([1.4, .8, .3], np.float32)
    clouds = sum(np.sin(x / W * f * 6.3 + p) * np.sin(s * f * 21 + q + np.sin(u * f * 3)) / k for k, (f, p, q) in enumerate(((1.3, 1, 2), (2.9, 4, 1), (5.3, 2, 5), (11, 0, 3)), 1))
    im *= 1 + .16 * np.clip(clouds, -1, 1.5)[..., None] * (1 - t * .4)
    for base, amp, tone, seed in ((.50, .07, (.16, .15, .22), 1), (.57, .05, (.055, .062, .075), 2)):
        q = np.random.default_rng(seed).uniform(0, 6.3, 7)
        line = base + amp * sum(np.sin(u[0] * f * 6.3 + p) / f for f, p in zip((.8, 1.7, 3.1, 7, 15, 33, 71), q))
        hill = np.clip((s - line[None]) * H / 2, 0, 1)[..., None]
        im = im * (1 - hill) + hill * np.array(tone, np.float32) * (1 + (.12 * np.sin(x / 9 + 3 * np.sin(y / 14)))[..., None])
    im = np.where(water[..., None], im * .72 * (1 + .10 * np.sin(y / H * 900 / (.3 + 3 * (v - .6)) + 2 * np.sin(u * 40)))[..., None], im)
    k = W / 4032
    # A jetty with a house: boards, windows, lamps.
    box = lambda d, w, h, a, b, c, e: d.rectangle([a * w, b * h, c * w, e * h], fill=255)
    house = mask(lambda d, w, h: (box(d, w, h, .10, .47, .30, .66), d.polygon([(.08 * w, .47 * h), (.20 * w, .37 * h), (.32 * w, .47 * h)], fill=255)))
    boards = (.75 + .25 * (np.sin(y / k / 5.2) > -.85))[..., None]
    im = im * (1 - house) + house * np.array([.20, .045, .03], np.float32) * boards
    glass = mask(lambda d, w, h: [box(d, w, h, a, .51, a + .032, .565) for a in (.12, .17, .22, .26)])
    bars = ((np.abs((x / W * 1000) % 16 - 8) > .7) & (np.abs((y / H * 1000) % 27 - 12) > .7))[..., None]
    im = im * (1 - glass) + glass * np.array([2.6, 1.5, .55], np.float32) * bars
    deck = mask(lambda d, w, h: (box(d, w, h, .05, .655, .56, .672), [box(d, w, h, a, .66, a + .006, .76) for a in np.arange(.06, .56, .07)]))
    im = im * (1 - deck) + deck * np.array([.13, .10, .08], np.float32) * (.7 + .3 * (np.sin(x / k / 9) > -.9))[..., None]
    lamps = [(.36, .60), (.46, .60), (.555, .60)]
    posts = mask(lambda d, w, h: [box(d, w, h, a - .0012, b, a + .0012, .66) for a, b in lamps])
    im = im * (1 - posts) + posts * .02
    for a, b in lamps:
        im += np.where(np.hypot((u - a) * W, (v - b) * H) < 11 * k, 45, 0)[..., None] * np.array([1, .72, .4], np.float32)
        im += (.5 * np.exp(-((u - a) * W / (16 * k)) ** 2) * np.clip(1 - np.abs(v - .72) / .10, 0, 1) * water)[..., None] * np.array([1.5, .9, .4], np.float32)

    # A bare tree in front, down to twigs one pixel wide.
    def tree(d, w, h):
        def branch(px, py, a, length, wide, n):
            qx, qy = px + np.cos(a) * length, py - np.sin(a) * length
            d.line([px, py, qx, qy], fill=255, width=max(1, round(wide)))
            for _ in range(3 if n > 5 else 2) if n else ():
                branch(px + (qx - px) * r.uniform(.6, 1), py + (qy - py) * r.uniform(.6, 1), a + r.normal(0, .5), length * r.uniform(.62, .84), wide * .62, n - 1)
        branch(.87 * w, 1.02 * h, 1.62, .22 * h, .017 * w, 9)
    t = mask(tree)
    im = im * (1 - t) + t * np.array([.022, .018, .016], np.float32)
    grass = np.clip((v - .93 - .02 * np.sin(u * 9) - .03 * r.random(W)[None] * np.abs(np.sin(x / k / 6))) * H / 6, 0, 1)[..., None]
    return im * (1 - grass) + grass * np.array([.03, .05, .018], np.float32) * (.6 + .8 * r.random((H, W, 1), np.float32))


if __name__ == "__main__":
    import make_dngs as M
    rgb = scene() * .30  # room above white, as a camera leaves
    toXYZ = np.array([[.4360747, .3850649, .1430804], [.2225045, .7168786, .0606169], [.0139322, .0971045, .7141733]])
    cam = np.clip(rgb @ (np.linalg.inv(M.FM) @ toXYZ).T.astype(np.float32), 0, 1) * M.NEUTRAL.astype(np.float32)
    cam += np.random.default_rng(1).normal(0, 1, cam.shape).astype(np.float32) * np.sqrt(cam / 9000 + 2e-8)
    raw = np.clip(np.round(cam * 3567 + 528), 0, 4095).astype(np.uint16)
    M.write(Path(out), raw=raw, comp=7, tile=504, bps=12, black=528, white=4095, orientation=turned, focal35=focal,
            encode=lambda a: M.imagecodecs.ljpeg_encode(a, bitspersample=12) if a.ndim == 2 else M.ljpeg(a, 3))
    print(out, raw.shape)
