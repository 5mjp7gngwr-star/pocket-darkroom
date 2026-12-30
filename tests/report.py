"""Compare compare.mjs output with the reference: python report.py DIR"""
import json, sys
from pathlib import Path
import colour, numpy as np
d = Path(sys.argv[1]); cases = json.loads((d / "cases.json").read_text())
rd = lambda n, c: np.fromfile(d / n, np.float32).reshape(c["h"], c["w"], 3)
D65 = colour.CCS_ILLUMINANTS["CIE 1931 2 Degree Standard Observer"]["D65"]
lab = lambda v: colour.XYZ_to_Lab(colour.sRGB_to_XYZ(np.clip(v, 0, 1).astype(float)), D65)
de = lambda a, b: colour.delta_E(lab(a), lab(b), method="CIE 2000")
fails = 0
def name(c):
    x = [f"{k} {c[k]:.3g}" for k in ("ev", "halation", "grainAmount") if k in c]
    return f"{' '.join([c['film'], *(['on ' + c['print']] if 'print' in c else []), *x]):58}" if x or "print" in c else f"{c['film']:18}"
print("COLOUR, grain off, all spatial effects on (CIEDE2000)")
print(f"  {'':34}{'Python with exact Gaussians':>38}   {'stock Python (fast approximate blur)':>40}")
for c in cases:
    if c["grain"]: continue
    a = rd(f"out{c['id']}.f32", c)
    e, q = [de(a, rd(f"{n}{c['id']}.f32", c)) for n in ("exact", "ref")]
    # spektrafilm-rs meters single pixels, Python pre-blurs: a small exposure offset.
    ok = e.mean() < (.2 if c['ae'] else .05) and np.percentile(e, 99) < (.5 if c['ae'] else .2); fails += not ok
    print(f"  {name(c)} {c['image']:6}{c['um']:5} um{' AE' if c['ae'] else '   '} mean {e.mean():.4f}  p99 {np.percentile(e,99):.4f}  max {e.max():.3f}  |  mean {q.mean():.3f}  p99 {np.percentile(q,99):.3f}  max {q.max():6.3f}  {'ok' if ok else 'FAIL'}")
print("GRAIN on flat patches: engine / Python (std in 8-bit levels)")
def stats(q):
    q = q[16:-16, 16:-16] * 255; s = q.reshape(-1, 3); r = np.corrcoef(s.T); g = q[..., 1] - q[..., 1].mean()
    ac = [(g[:, :-k] * g[:, k:]).mean() / (g * g).mean() for k in (1, 2)]
    z = (s - s.mean(0)) / s.std(0)
    return s.mean(0), s.std(0), np.array([r[0, 1], r[0, 2], r[1, 2]]), np.array(ac), (z ** 3).mean(0)
for c in cases:
    if not c["grain"]: continue
    a, b = rd(f"out{c['id']}.f32", c), rd(f"ref{c['id']}.f32", c); n = c["h"]
    S = [[stats(x[:, i * n:(i + 1) * n]) for x in (a, b)] for i in range(c["w"] // n)]
    ratio = np.array([s[0][1] / s[1][1] for s in S]); mean = np.array([s[0][0] - s[1][0] for s in S])
    cor = np.array([s[0][2] - s[1][2] for s in S]); ac = np.array([s[0][3] - s[1][3] for s in S]); sk = np.array([s[0][4] - s[1][4] for s in S])
    # Two finite noisy samples differ by chance: judge means in standard errors
    # (neighbouring grain is correlated, about 5 pixels per independent sample).
    se = np.array([np.hypot(s[0][1], s[1][1]) for s in S]) * 5 ** .5 / (n - 32)
    z = abs(mean) / np.maximum(se, .02)
    ok = abs(ratio - 1).max() < .05 and z.max() < 4; fails += not ok
    m = S[4]
    print(f"  {name(c)}{c['um']:5} um  mid-grey std {np.round(m[0][1],2)} / {np.round(m[1][1],2)}  std ratio {ratio.min():.3f}..{ratio.max():.3f}  mean diff max {abs(mean).max():.2f} ({z.max():.1f} sigma)  corr diff max {abs(cor).max():.3f}  autocorr diff max {abs(ac).max():.3f}  skew diff max {abs(sk).max():.3f}  {'ok' if ok else 'FAIL'}")
print("SEAMS: 256 px tiles against one piece")
for c in cases:
    if not (d / f"tiled{c['id']}.f32").exists(): continue
    q = abs(rd(f"tiled{c['id']}.f32", c) - rd(f"out{c['id']}.f32", c)) * 255
    ok = q.max() < 1; fails += not ok
    print(f"  {c['film']:18} {c['image']:6}{c['um']:5} um {'grain' if c['grain'] else '     '} max {q.max():.4f}  mean {q.mean():.5f} (8-bit levels)  {'ok' if ok else 'FAIL'}")
sys.exit(bool(fails))
