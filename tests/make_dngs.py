"""Synthetic DNGs laid out like iPhone files, plus the ideal linear result.

    python make_dngs.py OUT_DIR

No real iPhone file could be used here, so these check the decoder against
known values: Bayer and Apple-style LinearRaw, lossless JPEG and JPEG XL.
"""
import json, struct, sys
from pathlib import Path
import imagecodecs, numpy as np

W, H = 1200, 900
CM = np.array([[.95, -.35, -.10], [-.45, 1.30, .15], [-.08, .20, .55]])  # XYZ -> camera
NEUTRAL = np.array([.5, 1., .6])
FM = np.array([[.60, .22, .14422], [.25, .70, .05], [.02, .10, .70521]])  # white-balanced -> XYZ D50
P = np.array([[1.3459433, -.2556075, -.0511118], [-.5445989, 1.5081673, .0205351], [0, 0, 1.2118128]])


def srat(v): return b"".join(struct.pack("<ii", round(x * 1e6), 10 ** 6) for x in np.ravel(v))
def rat(v): return b"".join(struct.pack("<II", round(x * 1e6), 10 ** 6) for x in np.ravel(v))


def ljpeg(t, nc, pred=1, restart=False):
    """Lossless JPEG with nc interleaved components (12-bit)."""
    h = t.shape[0]; v = t.reshape(h, -1, nc).astype(int); w = v.shape[1]
    a, b, c = np.zeros((3, *v.shape), int)
    a[:, 1:] = v[:, :-1]; b[1:] = v[:-1]; c[1:, 1:] = v[:-1, :-1]
    px = {1: a, 4: a + b - c, 5: a + ((b - c) >> 1), 6: b + ((a - c) >> 1), 7: (a + b) >> 1}[pred]
    px[:, 0] = b[:, 0]
    first = slice(None, None, 1) if restart else slice(0, 1)
    px[first] = a[first]; px[first, 0] = 2048
    d = (v - px).ravel()
    s = np.where(d == 0, 0, np.floor(np.log2(np.maximum(abs(d), 1))).astype(int) + 1)
    n = 5 + s  # 17 categories, all with 5-bit codes
    bits = (s << s) | np.where(d < 0, d + (1 << s) - 1, d)

    def pack(bits, n):
        end = np.cumsum(n); i = np.arange(end[-1]); k = np.repeat(np.arange(len(n)), n)
        o = np.packbits(np.r_[(bits[k] >> (end[k] - 1 - i)) & 1, np.ones(-end[-1] % 8, int)].astype(np.uint8)).tobytes()
        return o.replace(b"\xff", b"\xff\0")
    row = w * nc
    data = b"".join(pack(bits[y * row:(y + 1) * row], n[y * row:(y + 1) * row]) + (bytes([255, 0xD0 + y % 8]) if y < h - 1 else b"")
                    for y in range(h)) if restart else pack(bits, n)
    seg = lambda m, b: struct.pack(">HH", m, len(b) + 2) + b
    return (b"\xff\xd8" + seg(0xFFC3, struct.pack(">BHHB", 12, h, w, nc) + b"".join(bytes([i, 0x11, 0]) for i in range(nc)))
            + seg(0xFFC4, bytes([0, 0, 0, 0, 0, 17] + [0] * 11) + bytes(range(17)))
            + (seg(0xFFDD, struct.pack(">H", w)) if restart else b"")
            + seg(0xFFDA, bytes([nc]) + b"".join(bytes([i, 0]) for i in range(nc)) + bytes([pred, 0, 0])) + data + b"\xff\xd9")


def write(path, raw, comp, tile, bps, black, white, encode, cfa=None, extra=(), orientation=1, focal35=None):
    """IFD0 with a tiny preview, raw image in a SubIFD, like Apple's files."""
    h, w = raw.shape[:2]; spp = 1 if raw.ndim == 2 else 3
    blobs = []
    for y in range(0, h, tile):
        for x in range(0, w, tile):
            t = raw[y:y + tile, x:x + tile]
            t = np.pad(t, [(0, tile - t.shape[0]), (0, tile - t.shape[1])] + [(0, 0)] * (raw.ndim - 2), mode="edge")
            blobs.append(encode(t))
    S = lambda *v: (3, len(v), struct.pack(f"<{len(v)}H", *v))
    L = lambda *v: (4, len(v), struct.pack(f"<{len(v)}I", *v))
    f = bytearray(b"II*\0\0\0\0\0")
    offs = []
    for b in blobs:
        offs.append(len(f)); f += b; f += b"\0" * (len(f) % 2)

    def ifd(tags):
        base = len(f); size = 2 + 12 * len(tags) + 4; data = bytearray(); rows = b""
        for t in sorted(tags):
            ty, n, b = tags[t]
            if len(b) <= 4: rows += struct.pack("<HHI", t, ty, n) + b.ljust(4, b"\0")
            else:
                rows += struct.pack("<HHII", t, ty, n, base + size + len(data)); data += b + b"\0" * (len(b) % 2)
        f.extend(struct.pack("<H", len(tags)) + rows + b"\0" * 4 + data)
        return base
    r = {254: L(0), 256: L(w), 257: L(h), 258: S(*[bps] * spp), 259: S(comp) if comp < 65536 else L(comp), 262: S(32803 if cfa else 34892),
         277: S(spp), 284: S(1), 322: L(tile), 323: L(tile), 324: L(*offs), 325: L(*[len(b) for b in blobs]),
         50714: S(*[black] * spp), 50717: L(*[white] * spp), 50719: L(0, 0), 50720: L(w, h)}
    if cfa: r[33421] = S(2, 2); r[33422] = (1, 4, bytes(cfa))
    r.update(dict(extra))
    sub = ifd(r)
    pv = len(f); f.extend(bytes(16 * 12 * 3))
    T = lambda s: (2, len(s) + 1, s.encode() + b"\0")
    # With a camera and a place, to see that only the time is passed on.
    exif = ifd({33434: (5, 1, rat([.01])), 36867: T("2024:07:09 18:05:06"), 36881: T("+02:00"), 37521: T("123"), 42036: T("Secret Lens"),
                **({41989: S(focal35)} if focal35 else {})})
    gps = ifd({1: T("N"), 2: (5, 3, rat([48, 51, 29]))})
    root = ifd({34665: L(exif), 34853: L(gps), 254: L(1), 256: L(16), 257: L(12), 258: S(8, 8, 8), 259: S(1), 262: S(2), 273: L(pv), 274: S(orientation), 277: S(3),
                278: L(12), 279: L(576), 330: L(sub), 50706: (1, 4, bytes([1, 6, 0, 0])), 50708: (2, 11, b"Test Phone\0"),
                50721: (10, 9, srat(CM)), 50964: (10, 9, srat(FM)), 50728: (5, 3, rat(NEUTRAL)), 50778: S(21), 50730: (10, 1, srat([.5]))})
    struct.pack_into("<I", f, 4, root)
    path.write_bytes(f)


if __name__ == "__main__":
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    y, x = np.mgrid[0:H, 0:W]
    # Smooth scene as white-balanced camera RGB, inside 0..1.
    bal = np.stack([.45 + .4 * np.sin(x / 90 + k) * np.cos(y / 70 - k) for k in range(3)], -1) * (.2 + .8 * x[..., None] / W)
    cam = bal * NEUTRAL
    ideal = lambda b: np.clip(b @ (P @ FM).T * 2 ** .5, 0, None).astype(np.float32)
    truth = {}


    def save(name, tol, value, **kw):
        write(out / f"{name}.dng", **kw); value.tofile(out / f"{name}.f32"); truth[name] = tol


    q = lambda v, b, w: np.round(v * (w - b) + b).astype(np.uint16)
    rgb = q(cam, 528, 4095)
    back = ((rgb.astype(float) - 528) / (4095 - 528)) / NEUTRAL
    assert (imagecodecs.jpegsof3_decode(ljpeg(rgb[:504, :504], 3, 6)) == rgb[:504, :504]).all()  # encoder sanity, by another decoder
    for pred, restart in ((1, False), (4, False), (5, False), (6, True), (7, False)):
        save(f"proraw_ljpeg_p{pred}", 2e-6, ideal(back), raw=rgb, comp=7, tile=504, bps=12, black=528, white=4095,
             encode=lambda t: ljpeg(t, 3, pred, restart))
    save("proraw_jxl", 1e-3, ideal(back), raw=rgb << 4, comp=52546, tile=504, bps=16, black=528 << 4, white=4095 << 4, orientation=6,
         encode=lambda t: imagecodecs.jpegxl_encode(t, lossless=True, bitspersample=16))
    save("proraw_jxl_lossy", 6e-2, ideal(back), raw=rgb << 4, comp=52546, tile=504, bps=16, black=528 << 4, white=4095 << 4,
         encode=lambda t: imagecodecs.jpegxl_encode(t, distance=.5, bitspersample=16))
    bayer = q(cam, 528, 4095)
    cfa = np.where((y % 2 == 0) & (x % 2 == 0), bayer[..., 0], np.where((y % 2 == 1) & (x % 2 == 1), bayer[..., 2], bayer[..., 1])).astype(np.uint16)
    # DNG writers usually code a CFA tile as two interleaved half-width components.
    for name, enc in (("bayer_ljpeg_1", lambda t: imagecodecs.ljpeg_encode(t, bitspersample=12)), ("bayer_ljpeg_2", lambda t: ljpeg(t, 2))):
        save(name, 1.5e-2, ideal(bal), raw=cfa, comp=7, tile=256, bps=12, black=528, white=4095, encode=enc, cfa=(0, 1, 1, 2))


    def pack12(t):
        b = np.unpackbits(t.astype(">u2").view(np.uint8).reshape(*t.shape, 2), axis=-1)[..., 4:]
        return np.packbits(b.reshape(t.shape[0], -1), axis=-1).tobytes()
    save("bayer_packed12", 1.5e-2, ideal(bal), raw=cfa, comp=1, tile=256, bps=12, black=528, white=4095, encode=pack12, cfa=(0, 1, 1, 2))
    # For the app: portrait, stored sideways like an iPhone does, larger than the preview.
    write(out / "portrait.dng", raw=np.pad(rgb, ((0, 612), (0, 816), (0, 0)), "reflect"), comp=7, tile=504, bps=12, black=528, white=4095,
          orientation=6, focal35=77, encode=lambda t: ljpeg(t, 3, 1))
    (out / "truth.json").write_text(json.dumps(truth))
    print(list(truth))
