// Camera effects against their formulas, with the shipped WASM, through the app's own code:
//   node camera.test.mjs
// The formulas are written again here, another way where there is one, so that a mistake shows.
import fs from 'node:fs';
import path from 'node:path';
const web = path.resolve(import.meta.dirname, '../web');
const m = await import(`${web}/pkg/pd_engine.js`), lab = await import(`${web}/lab.js`), { cameraOf, withCamera, pinhole, CAMERA } = await import(`${web}/camera.js`);
await m.default({ module_or_path: fs.readFileSync(`${web}/pkg/pd_engine_bg.wasm`) });
let bad = 0;
const check = (ok, text) => { bad += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };
const FILM = 35, BANDS = [[590, 605, 620, 635, 650], [510, 525, 540, 555, 570], [430, 445, 460, 475, 490]].map((b) => b.map((l) => l * 1e-6));
const COLOURS = ['red', 'green', 'blue'], pct = (v) => `${(v * 100).toFixed(2)}%`;

/** A photo given by a function that is a sum of products a(x) b(y), and its small copy: true averages. */
function photo(W, H, terms, long = 1440) {
  const k = Math.min(1, long / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
  const averages = (f, n, out) => { // of whole and part pixels, as the DNG reader makes them
    const o = new Float64Array(out), r = out / n;
    for (let i = 0; i < n; i++) { const a = i * r, b = a + r, p = Math.min(out - 1, Math.floor(a)), v = f(i); if (b > p + 1 && p + 1 < out) { o[p] += v * (p + 1 - a); o[p + 1] += v * (b - p - 1); } else o[p] += v * r; }
    return o;
  };
  const data = new Float32Array(w * h * 3);
  for (const [a, b] of terms) {
    const p = averages(a, W, w), q = averages(b, H, h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) { const v = p[x] * q[y]; data[i] += v; data[i + 1] += v; data[i + 2] += v; }
  }
  const full = { width: W, height: H, info: {}, region(x0, y0, rw, rh) {
    const o = new Float32Array(rw * rh * 3);
    for (const [a, b] of terms) for (let y = 0, i = 0; y < rh; y++) { const q = b(y0 + y); for (let x = 0; x < rw; x++, i += 3) { const v = a(x0 + x) * q; o[i] += v; o[i + 1] += v; o[i + 2] += v; } }
    return o;
  } };
  return { full, small: { width: w, height: h, data, ev: 0 } };
}
const camera = (l, focal35 = null) => cameraOf(withCamera(l), { focal35 });

// ---- pinhole ----------------------------------------------------------------------

const J0 = (x) => { let s = 0; const n = 24 + Math.ceil(x); for (let i = 0; i < n; i++) s += Math.cos(x * Math.sin(Math.PI * (i + .5) / n)); return s / n; };
/** The spot a distant point makes: Fresnel's integral over the hole. */
function spot(d, f, l) {
  const a = d / 2, n = 160, k = 2 * Math.PI / (l * f);
  return (r) => { let re = 0, im = 0; for (let i = 0; i < n; i++) { const p = (i + .5) / n * a, w = J0(k * p * r) * p; re += w * Math.cos(k * p * p / 2); im += w * Math.sin(k * p * p / 2); } return (re * re + im * im) * (k * a / n) ** 2; };
}
/** Contrast left of v lines per mm, from that spot. engine/camera uses the overlap of two holes instead. */
function contrasts(d, f, band, list) {
  const out = list.map(() => 0);
  for (const l of band) {
    const I = spot(d, f, l), R = 3.5 * d + 6 * l * f / d, n = 900, h = R / n;
    for (let i = 0; i < n; i++) { const r = (i + .5) * h, w = I(r) * 2 * Math.PI * r * h / (Math.PI * d * d / 4) / band.length; list.forEach((v, j) => { out[j] += w * J0(2 * Math.PI * v * r); }); }
  }
  return out;
}
const LINES = [1, 2, 4, 6, 8, 10];
for (const [lens, focal35, W, H] of [['pinhole', null, 8064, 6048], ['pinhole-soft', null, 8064, 6048], ['pinhole', 77, 4032, 3024], ['pinhole', 13, 4032, 3024]]) {
  const look = withCamera({ lens }), info = { focal35, full: [W, H] }, { f, d, stop } = pinhole(look, info), um = FILM * 1000 / W;
  const F = (focal35 ?? 24) * (Math.hypot(W, H) * um / 1000) / Math.hypot(36, 24), D = (lens === 'pinhole' ? 1 : 2) * 1.9 * Math.sqrt(F * 550e-6);
  check(Math.abs(f / F - 1) < 1e-4 && Math.abs(d / D - 1) < 1e-4 && m.camera_pinhole(W, H, focal35 ?? 24, lens === 'pinhole' ? 1 : 2).every((v, i) => Math.abs(v / [F, D][i] - 1) < 1e-4),
    `${lens}, ${focal35 ?? '24 (assumed)'} mm view, ${W} x ${H}: hole ${D.toFixed(3)} mm, ${F.toFixed(1)} mm from the film, f/${stop.toFixed(0)}`);
  const want = BANDS.map((b) => contrasts(D, F, b, LINES)), rows = [];
  let worst = 0, worstAbs = 0;
  for (const [angle, px, py] of [[0, .5, .5], [Math.PI / 2, .5, .5], [Math.PI / 4, .3, .7], [0, .85, .2]]) {
    // Patterns of lines, all at once: bright to dark and back v times per mm of film.
    const k = LINES.map((v) => [Math.cos(angle), Math.sin(angle)].map((q) => 2 * Math.PI * v * um / 1000 * q)), one = () => 1, A = .07;
    const p = photo(W, H, [[() => .5, one], ...k.flatMap(([kx, ky]) => [[(x) => A * Math.cos(kx * x), (y) => Math.cos(ky * y)], [(x) => -A * Math.sin(kx * x), (y) => Math.sin(ky * y)]])]);
    const s = lab.throughCamera(p.full, p.small, p.full, camera({ lens }, focal35)), n = 420, x0 = Math.round(W * px - n / 2), y0 = Math.round(H * py - n / 2), o = s.region(x0, y0, n, n), N = 1 + 2 * LINES.length;
    // Least squares of a grey and each pattern's cosine and sine, with the darkening taken off.
    const M = Array.from({ length: N }, () => new Float64Array(N + 3)), q = new Float64Array(N);
    for (let y = 0; y < n; y += 3) for (let x = angle ? y % 2 : 0; x < n; x += angle ? 2 : 1) {
      const X = x0 + x, Y = y0 + y, r2 = ((X + .5 - W / 2) ** 2 + (Y + .5 - H / 2) ** 2) * (um / 1000) ** 2, g = Math.cos(Math.atan(Math.sqrt(r2) / F)) ** 4;
      q[0] = 1; k.forEach(([kx, ky], i) => { const t = kx * X + ky * Y; q[1 + 2 * i] = Math.cos(t); q[2 + 2 * i] = Math.sin(t); });
      for (let a = 0; a < N; a++) { for (let b = 0; b < N; b++) M[a][b] += q[a] * q[b]; for (let c = 0; c < 3; c++) M[a][N + c] += q[a] * o[(y * n + x) * 3 + c] / g; }
    }
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) if (a !== b) { const f2 = M[b][a] / M[a][a]; for (let c = a; c < N + 3; c++) M[b][c] -= f2 * M[a][c]; }
    LINES.forEach((v, i) => {
      const got = [0, 1, 2].map((c) => (M[1 + 2 * i][N + c] / M[1 + 2 * i][1 + 2 * i] / A) / (M[0][N + c] / M[0][0] / .5));
      got.forEach((g, ch) => { const w = want[ch][i]; worstAbs = Math.max(worstAbs, Math.abs(g - w)); if (Math.abs(w) >= .1) worst = Math.max(worst, Math.abs(g / w - 1)); });
      if (!angle && px === .5) rows.push(`${v}: ${pct(want[1][i])} / ${pct(got[1])}`);
    });
  }
  console.log(`     contrast left at lines per mm of film, green, formula / measured:  ${rows.join('   ')}`);
  check(worst < .02 && worstAbs < .01, `${lens} ${focal35 ?? 24} mm: softness off the formula by ${pct(worst)} at most where a tenth or more of the contrast is left, ${pct(worstAbs)} of full contrast anywhere; three colours, lines upright, level and slanting, at three places`);
}
{ // The spot itself: how wide a point of light becomes, half as bright as its middle.
  const W = 8064, H = 6048, um = FILM * 1000 / W, F = 24 * Math.hypot(W, H) * um / 1000 / Math.hypot(36, 24);
  for (const [lens, size] of [['pinhole', 1], ['pinhole-soft', 2]]) {
    const D = size * 1.9 * Math.sqrt(F * 550e-6), g = (x, c) => Math.exp(-((x - c) ** 2) / 2 / 12 ** 2); // a soft point, 12 pixels
    const p = photo(W, H, [[(x) => 50 * g(x, W / 2), (y) => g(y, H / 2)]]), s = lab.throughCamera(p.full, p.small, p.full, camera({ lens })), n = 500, o = s.region(W / 2 - n / 2, H / 2, n, 1);
    // The same from the formula: the spot, blurred by the same soft point.
    const w = BANDS[1].map((l) => spot(D, F, l)), step = 2, R = 300, S = new Float64Array(R);
    for (let i = 0; i < R; i++) S[i] = w.reduce((a, q) => a + q(i * step * um / 1000), 0);
    const at = (x) => { let sum = 0; for (let j = -40; j <= 40; j++) for (let i = -40; i <= 40; i++) { const r = Math.hypot(x + i * step, j * step) / step, k = Math.floor(r); if (k + 1 < R) sum += (S[k] * (1 - r + k) + S[k + 1] * (r - k)) * Math.exp(-(i * i + j * j) * step * step / 2 / 144); } return sum; };
    const half = (f) => { const top = f(0); let a = 0, b = 240; for (let i = 0; i < 30; i++) { const q = (a + b) / 2; if (f(q) > top / 2) a = q; else b = q; } return 2 * a * um / 1000; };
    const mine = half((x) => { const u = x + n / 2, k = Math.floor(u); return o[k * 3 + 1] * (1 - u + k) + o[k * 3 + 4] * (u - k); }), its = half(at);
    check(Math.abs(mine / its - 1) < .02, `${lens}: a point of light becomes ${mine.toFixed(4)} mm wide, by the formula ${its.toFixed(4)} mm (${pct(mine / its - 1)})`);
  }
}
for (const [focal35, W, H, square] of [[null, 8064, 6048, false], [null, 8064, 6048, true], [13, 4032, 3024, false], [120, 3024, 4032, false]]) {
  const p = photo(W, H, [[() => .5, () => 1]]), s = lab.throughCamera(p.full, p.small, p.full, camera({ lens: 'pinhole', square }, focal35)), F = (focal35 ?? 24) * FILM * Math.hypot(W, H) / Math.max(W, H) / Math.hypot(36, 24);
  let worst = 0, corner;
  for (let j = 0; j <= 8; j++) for (let i = 0; i <= 8; i++) {
    const x = Math.round(i / 8 * (s.width - 1)), y = Math.round(j / 8 * (s.height - 1)), o = s.region(x, y, 1, 1), r = Math.hypot(x + .5 - s.width / 2, y + .5 - s.height / 2) * FILM / Math.max(W, H), want = .5 * Math.cos(Math.atan(r / F)) ** 4;
    for (const v of o) worst = Math.max(worst, Math.abs(v / want - 1));
    if (!i && !j) corner = [o[1] / .5, want / .5];
  }
  check(worst < .02, `darkening, ${focal35 ?? 24} mm${square ? ', square' : ''}: corners keep ${pct(corner[0])} of the light, by the cosine-fourth law ${pct(corner[1])} (${Math.log2(corner[1]).toFixed(2)} stops); worst of 81 places off by ${pct(worst)}`);
}

// ---- the others --------------------------------------------------------------------------

{
  const W = 8064, H = 6048, one = () => 1, fine = photo(W, H, [[() => .5, one], [(x) => .3 * Math.cos(x * Math.PI / 3), one]]), flat = photo(W, H, [[() => .5, one]]);
  const swing = (o) => { let a = 0, b = 0, n = 0; for (let i = 0; i < 600 - 3; i++) { const u = o[i * 3 + 1], v = o[i * 3 + 10]; a += (u - v) ** 2; b += (u + v) / 2; n++; } return Math.sqrt(a / n / 2) / (b / n) / .6; }; // half a line apart
  const toy = lab.throughCamera(fine.full, fine.small, fine.full, camera({ lens: 'toy', toy: 1 }));
  const mid = swing(toy.region(W / 2 - 300, H / 2, 600, 4)), side = swing(toy.region(W - 700, H / 2, 600, 4));
  check(mid > .9 && side < .02, `toy lens at 100%: lines 6 pixels apart keep ${pct(mid)} of their contrast in the middle, ${pct(side)} at the edge`);
  const t = lab.throughCamera(flat.full, flat.small, flat.full, camera({ lens: 'toy', toy: 1 })), h = lab.throughCamera(flat.full, flat.small, flat.full, camera({ lens: 'toy', toy: .5 }));
  const stops = (s, x, y) => Math.log2(s.region(x, y, 1, 1)[1] / .5);
  check(Math.abs(stops(t, W / 2, H / 2)) < .001 && Math.abs(stops(t, 0, 0) + 2.2) < .02 && Math.abs(stops(h, 0, 0) + 1.1) < .02, `its corners are ${stops(t, 0, 0).toFixed(2)} stops darker at 100%, ${stops(h, 0, 0).toFixed(2)} at 50%, the middle is as metered`);
}
{
  const W = 2000, H = 1500, line = 1720, p = photo(W, H, [[() => .1, () => 1], [(x) => (Math.abs(x - line) < 6 ? 1 : 0), () => 1]]), s = lab.throughCamera(p.full, p.small, p.full, camera({ lens: 'toy', toy: 1 }));
  const o = s.region(1600, H / 2, 400, 1), centre = [0, 1, 2].map((c) => { let a = 0, b = 0; for (let x = 0; x < 400; x++) { const v = Math.max(0, o[x * 3 + c] - .12); a += v; b += v * x; } return 1600 + b / a + .5; });
  check(centre[0] < centre[1] && centre[1] < centre[2] && centre[2] - centre[0] < 12 && Math.abs(centre[1] - line) > 8, `it bends and fringes slightly: a line at ${line} comes out at ${centre.map((v) => v.toFixed(1)).join(', ')} (red, green, blue) of ${W}`);
}
{
  // Light leaks: at the edges at 50%, everywhere at 100%, and smoothly from one to the other.
  // Measured in the red light, which gets furthest, as stops that it adds to a middle grey.
  // The middle is the middle half of the width and of the height.
  const N = 250, seeds = Array.from({ length: N }, (_, i) => 1 + i * 398_939 % 999_999), GREY = .184; // from the numbers Shuffle draws
  const light = (W, H, leak, seed) => {
    const black = new Float32Array(W * H * 3), small = { width: W, height: H, data: black, ev: 0 }, s = lab.arraySource(W, H, black);
    return lab.throughCamera(s, small, s, camera({ leak, seed })).region(0, 0, W, H).filter((_, i) => i % 3 === 0).map((v) => Math.log2(1 + v / GREY));
  };
  const inside = (d, W, H) => { let top = 0, sum = 0, n = 0; for (let y = H / 4; y < H * 3 / 4; y++) for (let x = W / 4; x < W * 3 / 4; x++) { const v = d[y * W + x]; top = Math.max(top, v); sum += 2 ** v - 1; n++; } return [top, Math.log2(1 + sum / n)]; };
  const most = (d) => d.reduce((a, b) => Math.max(a, b), 0);
  let middle = 0, edge = Infinity, flood = Infinity, tinted = 0;
  for (const [W, H] of [[256, 192], [192, 256], [192, 192]]) for (const seed of seeds) {
    const half = light(W, H, .5, seed);
    middle = Math.max(middle, inside(half, W, H)[0]); edge = Math.min(edge, most(half)); tinted = Math.max(tinted, half.filter((v) => v > 1 / 3).length / half.length);
    flood = Math.min(flood, inside(light(W, H, 1, seed), W, H)[1]);
  }
  check(new Set(seeds).size === N && middle < 1 / 30, `light leak at 50%, ${N} shuffles, each level, upright and square: at most ${middle.toFixed(4)} stops anywhere in the middle half (limit 1/30, a tenth of an exposure step)`);
  check(edge > 1, `and every one is there to see: ${edge.toFixed(2)} stops or more at the edge (limit 1); it shows, with a third of a stop, on ${pct(tinted)} of the photo at most`);
  check(flood > 1, `at 100% every one floods the middle: ${flood.toFixed(2)} stops or more on average (limit 1)`);
  // Every notch of the slider for some, every tenth for all.
  let less = 0, jump = 0, stuck = 0;
  for (const [list, by] of [[seeds.slice(0, 20), 1], [seeds, 10]]) for (const seed of list) {
    let was = light(128, 96, 0, seed), mid = 0;
    for (let n = by; n <= 100; n += by) {
      const d = light(128, 96, n / 100, seed), m = inside(d, 128, 96)[1];
      for (let i = 0; i < d.length; i++) { less = Math.min(less, d[i] - was[i]); if (by === 1) jump = Math.max(jump, d[i] - was[i]); }
      if (n > 50 && m <= mid) stuck++;
      [was, mid] = [d, m];
    }
  }
  check(less > -1e-6 && !stuck && jump < 1 / 3, `in between it only grows, everywhere, and in the middle with every step above 50%; one notch of the slider changes no place by more than ${jump.toFixed(2)} stops (limit 1/3, one exposure step)`);
}
const scene = () => { const W = 3000, H = 2250, a = (k, p) => (x) => .5 + .45 * Math.sin(x / k + p); return photo(W, H, [[a(3.1, 0), a(5.3, 1)], [a(61, 2), a(97, 0)], [(x) => (x % 700 < 9 ? 20 : 0), (y) => (y % 600 < 9 ? 1 : 0)]]); };
{
  const p = scene(), W = 3000, H = 2250;
  for (const l of [{ lens: 'pinhole' }, { lens: 'toy', toy: .8 }, { leak: .7, seed: 5 }, { lens: 'toy', toy: .4, leak: .5, seed: 9, square: true }, { square: true }]) {
    const s = lab.throughCamera(p.full, p.small, p.full, camera(l)), whole = s.region(0, 0, s.width, s.height);
    let off = 0;
    for (const [x, y, w, h] of [[0, 0, 300, 200], [s.width / 2 - 333, s.height / 2 - 77, 555, 222], [s.width - 401, s.height - 31, 401, 31], [700, 1100, 9, 700]]) { const o = s.region(x, y, w, h); for (let j = 0; j < h; j++) for (let i = 0; i < w * 3; i++) off = Math.max(off, Math.abs(o[j * w * 3 + i] - whole[((y + j) * s.width + x) * 3 + i])); }
    // The preview works on the small copy: it must show what the full size will be.
    const [, , w, h] = m.camera_frame(p.small.width, p.small.height, !!l.square), v = lab.throughCamera(lab.arraySource(p.small.width, p.small.height, p.small.data), p.small, p.full, camera(l)).region(0, 0, w, h), g = 24, k = s.width / w;
    const mean = (d, ww, x0, y0, n) => { let q = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) q += d[((y0 + y) * ww + x0 + x) * 3]; return q / n / n; };
    let shift = 0;
    for (let y = 0; y + g <= h; y += g) for (let x = 0; x + g <= w; x += g) { const a = mean(v, w, x, y, g), b = mean(whole, s.width, Math.round(x * k), Math.round(y * k), Math.round(g * k)); shift = Math.max(shift, Math.abs(Math.log2(a / b))); }
    check(off < 1e-5 && shift < .1 && whole.every((q) => q >= 0 && Number.isFinite(q)), `${JSON.stringify(l)}: any part equals the same part of the whole (${off.toExponential(1)}); preview and full size agree, areas within ${shift.toFixed(3)} stops`);
  }
  const plain = p.full.region(0, 0, W, H), leaks = [1, 2, 2].map((seed) => lab.throughCamera(p.full, p.small, p.full, camera({ leak: .5, seed })).region(0, 0, W, H));
  let less = 0, same = true, other = 0; const sum = [0, 0, 0];
  for (let i = 0; i < plain.length; i++) { less = Math.min(less, leaks[1][i] - plain[i]); same &&= leaks[1][i] === leaks[2][i]; other += Math.abs(leaks[0][i] - leaks[1][i]) > .01; sum[i % 3] += leaks[1][i] - plain[i]; }
  check(less >= -1e-6 && same && other > 1e5 && sum[0] > sum[1] && sum[1] > sum[2] && sum[2] > 0, `a leak only adds light, ${sum.map((v) => (v / sum[0]).toFixed(2)).join(' : ')} red, green, blue; the same number gives the same leak, another number another one`);
  const bright = (ev) => { const s = lab.throughCamera(p.full, p.small, p.full, camera({ leak: .5, seed: 2 }), ev), o = s.region(0, 0, W, 40), q = p.full.region(0, 0, W, 40); let a = 0; for (let i = 0; i < o.length; i += 3) a += o[i] - q[i]; return a * 2 ** ev; };
  check(Math.abs(bright(2) / bright(0) - 1) < 1e-3, 'the exposure setting does not change how much light leaked in');
  const off = cameraOf(withCamera({}));
  check(off === null && lab.throughCamera(p.full, p.small, p.full, off) === p.full && lab.throughCamera(p.full, p.small, p.full, null) === p.full, 'all off: the engines get the photo itself');
  check(JSON.stringify(withCamera({ film: 'x', lens: 'nonsense', toy: 7, leak: -1, seed: .5 })) === JSON.stringify({ film: 'x', ...CAMERA }), 'a look from an old or damaged preset has every effect off');
}
process.exit(bad ? 1 : 0);
