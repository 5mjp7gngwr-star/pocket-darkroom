"""Do Save and Save with Original agree for every control?   python match.py DIR
after with-original.test.mjs match DIR. Grain and glare are random, so colour is
compared over areas of 12 x 12 pixels, and grain by its strength."""
import json, sys
from pathlib import Path
import colour, numpy as np, tifffile
d, bad = Path(sys.argv[1]), 0
D65 = colour.CCS_ILLUMINANTS["CIE 1931 2 Degree Standard Observer"]["D65"]
lab = lambda v: colour.XYZ_to_Lab(colour.sRGB_to_XYZ(v / 255), D65)
B = 12
BW = "kodak_trix400_d76_8min", "ilford_hp5_plus", "kodak_t_max_100", "kodak_double_x_5222", "agfa_apx_400", "fujifilm_neopan_100_acros_ii"
def blocks(a):
    h, w = (n // B * B for n in a.shape[:2])
    return a[:h, :w].reshape(h // B, B, w // B, B, 3).transpose(0, 2, 1, 3, 4).reshape(-1, B * B, 3)
for f in sorted(d.glob("*.json"), key=lambda f: int(f.stem)):
    look = json.loads(f.read_text())
    a, b = (blocks(tifffile.imread(d / f"{f.stem}-{n}.tif")[..., :3].astype(float)) for n in ("fast", "original"))
    e = colour.delta_E(lab(a.mean(1)), lab(b.mean(1)), method="CIE 2000")
    # Grain: neighbouring pixels against each other, in the smoothest areas. Both pictures
    # choose those: one alone would pick where its own grain happens to be weak.
    s = [np.diff(x.reshape(-1, B, B, 3), axis=2).std((1, 2)).mean(1) for x in (a, b)]
    flat = s[0] + s[1] < np.quantile(s[0] + s[1], .3)
    ratio = np.median(s[0][flat]) / np.median(s[1][flat])
    tint = max(np.ptp(x, 2).max() for x in (a, b)) if look.get("film") in BW else 0
    grey = f', black and white: colours differ by {tint:.0f} at most' if look.get('film') in BW else ''
    bright = (b.mean() - a.mean())
    ok = e.mean() < 1 and np.percentile(e, 99) < 3 and .85 < ratio < 1.15 and tint == 0
    bad += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {', '.join(f'{k} {v:.3g}' if not isinstance(v, str) else v for k, v in look.items()) or 'all defaults':75} "
          f"colour mean {e.mean():.2f} p99 {np.percentile(e, 99):.2f} dE2000, brightness {bright:+.2f} of 255, grain {ratio:.2f} x{grey}")
sys.exit(bool(bad))
