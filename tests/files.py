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
c = json.loads((d / "crop.json").read_text()); x, y, w, h = (c["box"][k] for k in "xywh")
q = np.array(c["data"], float).reshape(c["h"], c["w"], 3)
want = a[y:y + h, x:x + w]
want = {1: want, 3: want[::-1, ::-1], 6: np.rot90(want, -1), 8: np.rot90(want, 1)}[c["orientation"]]
e = abs(q - want)
# Tiles start elsewhere in the two renders, so the last digit of a blur can tip
# a single grain or an 8-bit rounding. More than a stray value would be a fault.
check(e.max() <= 3 and (e > 0).mean() < 1e-3, f"'Actual pixels' matches the saved file: max difference {e.max():.0f} of 255, {100 * (e > 0).mean():.3f}% of values differ")
sys.exit(bool(fails))
