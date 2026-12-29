"""Check the files the app saved: python files.py OUT_DIR

The JPEG is judged against the TIFF, and against Pillow's encoder at the same
quality; the on-screen "actual pixels" crop must equal the saved pixels.
"""
import io, json, sys
from pathlib import Path
import numpy as np, tifffile
from PIL import Image
d = Path(sys.argv[1]); fails = 0
def check(ok, text):
    global fails; fails += not ok; print("ok  " if ok else "FAIL", text)
with tifffile.TiffFile(d / "saved.tiff") as f:  # Pillow would rotate it
    raw, turn = f.asarray(), int(f.pages[0].tags[274].value)
t, j = Image.fromarray(raw), Image.open(d / "saved.jpeg")
j.load()
a, b = np.asarray(t).astype(float), np.asarray(j.convert("RGB")).astype(float)
check(a.shape == b.shape and j.getexif().get(274) == turn, f"same size {t.size} and orientation {j.getexif().get(274)}")
check(j.getexif().get_ifd(0x8769).get(0xA001) == 1, "JPEG is marked sRGB")
psnr = lambda x: 10 * np.log10(255 ** 2 / np.mean((x - a) ** 2))
buf = io.BytesIO(); t.convert("RGB").save(buf, "JPEG", quality=95, subsampling=0)
ref = psnr(np.asarray(Image.open(buf)).astype(float)); size = (d / "saved.jpeg").stat().st_size
check(abs(psnr(b) - ref) < .3 and size < 1.15 * buf.tell(), f"JPEG quality {psnr(b):.1f} dB, Pillow at quality 95 {ref:.1f} dB; size {size / 1e6:.2f} against {buf.tell() / 1e6:.2f} MB")
if len(sys.argv) > 2:  # the capture time in the test photo, and nothing about camera or place
    want = {36867: "2024:07:09 18:05:06", 36881: "+02:00", 37521: "123"}
    with tifffile.TiffFile(d / "saved.tiff") as f:
        te, names = f.pages[0].tags["ExifTag"].value, {t.code for t in f.pages[0].tags}
    je, top = j.getexif().get_ifd(0x8769), set(j.getexif())
    check(all(je.get(k) == v for k, v in want.items()), f"JPEG keeps the capture time {je.get(36867)} {je.get(36881)}")
    check((te["DateTimeOriginal"], te["OffsetTimeOriginal"], te["SubsecTimeOriginal"]) == tuple(want.values()), "TIFF keeps the capture time")
    raw_bytes = (d / "saved.jpeg").read_bytes()[:4000] + (d / "saved.tiff").read_bytes()[-4000:]
    check(34853 not in top | names and {0x112, 0x8769} == top and b"Secret" not in raw_bytes and b"Test Phone" not in raw_bytes, "no location, lens or camera in either")
c = json.loads((d / "crop.json").read_text())
q = np.array(c["data"], float).reshape(c["h"], c["w"], 3)
A, B, C, D, E, F = c["matrix"]  # stored pixels to screen; undo it for every screen pixel
yy, xx = np.mgrid[0:c["h"], 0:c["w"]] + .5
sx, sy = np.floor(A * (xx - E) + B * (yy - F)).astype(int), np.floor(C * (xx - E) + D * (yy - F)).astype(int)
on = (sx >= 0) & (sy >= 0) & (sx < a.shape[1]) & (sy < a.shape[0])
check(on.mean() > .5, f"{100 * on.mean():.0f}% of the screen shows the photo")
q, want = q[on], a[sy[on], sx[on]]
e = abs(q - want)
# Tiles start elsewhere in the two renders, so the last digit of a blur can tip
# a single grain or an 8-bit rounding. More than a stray value would be a fault.
check(e.max() <= 3 and (e > 0).mean() < 1e-3, f"'Actual pixels' matches the saved file: max difference {e.max():.0f} of 255, {100 * (e > 0).mean():.3f}% of values differ")
sys.exit(bool(fails))
