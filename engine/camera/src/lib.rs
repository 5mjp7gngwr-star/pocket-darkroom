//! Camera effects: the light a pinhole, a toy lens or a leaky camera would put
//! on the film. Both engines get the picture made here instead of the photo;
//! what they do with it is unchanged.
//!
//! Everything soft is worked out once, on the small copy of the photo that the
//! preview uses, and enlarged smoothly wherever it is needed. So a preview tile
//! and the same part of the saved file are the same, there are no seams, and a
//! 48 megapixel photo needs no more memory than a small one. Only the sharp
//! middle of the toy lens looks at the photo's own pixels.
use rustfft::{FftPlanner, num_complex::Complex32};
use std::f64::consts::PI;

/// Size of the film, as in spektrafilm: the long edge of the photo in mm.
pub const FILM_MM: f64 = 35.0;
/// Half the diagonal of a 36 x 24 mm frame, which "equivalent" focal lengths refer to.
const HALF_DIAGONAL: f64 = 21.633_307_652_783_9;
/// Light the ideal hole is made for, and the light each colour stands for, in mm.
const DESIGN: f64 = 550e-6;
const BANDS: [[f64; 5]; 3] = [[590e-6, 605e-6, 620e-6, 635e-6, 650e-6], [510e-6, 525e-6, 540e-6, 555e-6, 570e-6], [430e-6, 445e-6, 460e-6, 475e-6, 490e-6]];

// The toy lens at full strength. r is 0 in the middle and 1 in the corners.
const TOY_BLUR: f64 = 0.005; // blur in the corners, as a part of the diagonal
const TOY_SHARP: f64 = 0.2; // up to here nothing is soft
const TOY_DARK: f64 = 2.2; // stops in the corners
const TOY_BEND: f64 = 0.045; // the middle is this much larger
const TOY_FRINGE: [f64; 3] = [0.0, 0.003, 0.006]; // red, green and blue are this much out of step in the corners

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Lens {
    None,
    Pinhole { focal35: f64, size: f64 },
    Toy(f64),
}

#[derive(Clone, PartialEq, Debug)]
pub struct Settings {
    pub lens: Lens,
    pub square: bool,
    /// Strength of the light leak, 0 to 1, and which one.
    pub leak: f64,
    pub seed: u32,
    /// What a middle grey is in the picture: leaks are measured against it.
    pub grey: f64,
}

/// Three interleaved colours.
#[derive(Clone, Default)]
pub struct Image {
    pub w: usize,
    pub h: usize,
    pub d: Vec<f32>,
}

/// A part of the photo: x, y, width, height.
pub type Rect = [usize; 4];

/// The middle square, or all of it.
pub fn frame(w: usize, h: usize, square: bool) -> Rect {
    let m = w.min(h);
    if square { [(w - m) / 2, (h - m) / 2, m, m] } else { [0, 0, w, h] }
}

// ---- the pinhole ------------------------------------------------------------

/// Distance from hole to film and diameter of the hole in mm, for a photo of
/// this shape. `size` 1 is Rayleigh's ideal hole, 1.9 times the square root of
/// distance times wavelength.
pub fn pinhole(w: usize, h: usize, focal35: f64, size: f64) -> (f64, f64) {
    let diagonal = (w as f64).hypot(h as f64) / w.max(h) as f64 * FILM_MM;
    let f = focal35 * diagonal / 2.0 / HALF_DIAGONAL;
    (f, size * 1.9 * (f * DESIGN).sqrt())
}

/// How much contrast is left of detail with `v` lines per mm of film, behind a
/// hole of diameter `d` at distance `f` for light of wavelength `l` (all mm).
///
/// The Fresnel diffraction of a round hole and a distant subject, as a contrast:
/// two copies of the hole, `l f v` apart; over their overlap, the average of
/// cos(2 pi v x). A wide hole gives its plain shadow, a narrow one the usual
/// diffraction limit.
pub fn contrast(v: f64, d: f64, f: f64, l: f64) -> f64 {
    let (a, s) = (d / 2.0, l * f * v / 2.0);
    if s >= a {
        return 0.0;
    }
    // x = (a - s) (1 - t^2) takes the square root's steep end out of the sum.
    let n = 32 + (v * d * 24.0) as usize;
    let sum: f64 = (0..n)
        .map(|i| {
            let t = (i as f64 + 0.5) / n as f64;
            let x = (a - s) * (1.0 - t * t);
            (a * a - (x + s).powi(2)).max(0.0).sqrt() * (2.0 * PI * v * x).cos() * 2.0 * t
        })
        .sum();
    sum / n as f64 * (a - s) * 4.0 / (PI * a * a)
}

/// The next size a fast transform likes.
fn smooth(n: usize) -> usize {
    (n..).find(|&m| {
        let mut k = m;
        for p in [2, 3, 5] {
            while k % p == 0 {
                k /= p;
            }
        }
        k == 1 && m % 2 == 0
    }).unwrap()
}
fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-9 { 1.0 } else { (PI * x).sin() / (PI * x) }
}

/// The picture behind the hole, on the small copy. The averaging that made the
/// copy and the enlarging that follows blur a little too; that is taken off.
fn through_hole(p: &Image, full: (usize, usize), f: f64, d: f64) -> Image {
    let (w, h) = (p.w, p.h);
    let per_mm = w.max(h) as f64 / FILM_MM;
    let pad = (2.0 * d * per_mm).ceil() as usize + 16;
    let (nw, nh) = (smooth(w + pad), smooth(h + pad));
    let mut plan = FftPlanner::<f32>::new();
    // Contrast by detail, in steps of half a frequency bin.
    let step = 0.5 / nw.max(nh) as f64;
    let size = (0.72 / step) as usize;
    let table: Vec<Vec<f64>> = BANDS.iter().map(|b| (0..=size).map(|i| b.iter().map(|&l| contrast(i as f64 * step * per_mm, d, f, l)).sum::<f64>() / 5.0).collect()).collect();
    let (big, few) = (full.0.max(full.1), w.max(h));
    let ratio = (big as f64 / few as f64).max(1.0);
    let own = |n: usize| -> Vec<f64> {
        (0..n).map(|i| {
            let v = i.min(n - i) as f64 / n as f64;
            if ratio < 1.2 {
                return 3.0 / (2.0 + (2.0 * PI * v).cos()); // shown pixel by pixel
            }
            // Averages of whole pixels, or of parts of them too, which blurs a little more.
            let averaged = if big % few == 0 { sinc(v) / sinc(v / ratio) } else { sinc(v) * sinc(v / ratio) };
            1.0 / averaged / sinc(v).powi(4)
        }).collect()
    };
    let (ox, oy) = (own(nw), own(nh));
    // Past an edge the picture is mirrored.
    let mirror = |i: usize, n: usize, all: usize| if i < n { i } else if i - n < (all - n) / 2 { 2 * n - 1 - i } else { all - 1 - i }.min(n - 1);
    let mut out = Image { w, h, d: vec![0.0; w * h * 3] };
    let mut a = vec![Complex32::default(); nw * nh];
    let mut b = a.clone();
    let (rows, cols) = ((plan.plan_fft_forward(nw), plan.plan_fft_forward(nh)), (plan.plan_fft_inverse(nw), plan.plan_fft_inverse(nh)));
    let turn = |from: &[Complex32], to: &mut [Complex32], w: usize, h: usize| {
        for y0 in (0..h).step_by(16) {
            for x in 0..w {
                for y in y0..(y0 + 16).min(h) {
                    to[x * h + y] = from[y * w + x];
                }
            }
        }
    };
    for c in 0..3 {
        for y in 0..nh {
            let s = mirror(y, h, nh) * w;
            for x in 0..nw {
                a[y * nw + x] = Complex32::new(p.d[(s + mirror(x, w, nw)) * 3 + c], 0.0);
            }
        }
        rows.0.process(&mut a);
        turn(&a, &mut b, nw, nh);
        rows.1.process(&mut b);
        for x in 0..nw {
            let fx = x.min(nw - x) as f64 / nw as f64;
            for y in 0..nh {
                let v = fx.hypot(y.min(nh - y) as f64 / nh as f64) / step;
                let (i, t) = (v as usize, v.fract());
                let k = if i >= size { 0.0 } else { table[c][i] * (1.0 - t) + table[c][i + 1] * t };
                b[x * nh + y] *= (k * ox[x] * oy[y] / (nw * nh) as f64) as f32;
            }
        }
        cols.1.process(&mut b);
        turn(&b, &mut a, nh, nw);
        cols.0.process(&mut a);
        for y in 0..h {
            for x in 0..w {
                out.d[(y * w + x) * 3 + c] = a[y * nw + x].re;
            }
        }
    }
    out
}

// ---- smooth sampling ----------------------------------------------------------

fn bspline(t: f32) -> [f32; 4] {
    let u = 1.0 - t;
    [u * u * u / 6.0, (3.0 * t * t * t - 6.0 * t * t + 4.0) / 6.0, (3.0 * u * u * u - 6.0 * u * u + 4.0) / 6.0, t * t * t / 6.0]
}
fn catmull(t: f32) -> [f32; 4] {
    [((2.0 - t) * t - 1.0) * t / 2.0, ((3.0 * t - 5.0) * t * t + 2.0) / 2.0, ((4.0 - 3.0 * t) * t + 1.0) * t / 2.0, (t - 1.0) * t * t / 2.0]
}
/// First of four neighbours, held inside, and how far past the second one.
fn near(u: f64, n: usize) -> ([usize; 4], f32) {
    let i = u.floor();
    (std::array::from_fn(|k| (i as isize + k as isize - 1).clamp(0, n as isize - 1) as usize), (u - i) as f32)
}
/// One colour of a picture between its pixels. (0, 0) is the middle of the first.
#[inline(always)]
fn sample(d: &[f32], w: usize, h: usize, c: usize, u: f64, v: f64, kernel: impl Fn(f32) -> [f32; 4]) -> f32 {
    let (i, j) = (u.floor(), v.floor());
    if i >= 1.0 && j >= 1.0 && i + 3.0 <= w as f64 && j + 3.0 <= h as f64 {
        // Nearly always: all sixteen pixels are inside.
        let (kx, ky) = (kernel((u - i) as f32), kernel((v - j) as f32));
        let start = ((j as u32 as usize - 1) * w + i as u32 as usize - 1) * 3 + c;
        let mut sum = 0.0;
        for (n, k) in ky.into_iter().enumerate() {
            let r: &[f32; 10] = d[start + n * w * 3..][..10].try_into().unwrap();
            sum += (r[0] * kx[0] + r[3] * kx[1] + r[6] * kx[2] + r[9] * kx[3]) * k;
        }
        return sum;
    }
    let ((xs, tx), (ys, ty)) = (near(u, w), near(v, h));
    let (kx, ky) = (kernel(tx), kernel(ty));
    let mut sum = 0.0;
    for j in 0..4 {
        let row = ys[j] * w;
        let mut line = 0.0;
        for i in 0..4 {
            line += d[(row + xs[i]) * 3 + c] * kx[i];
        }
        sum += line * ky[j];
    }
    sum
}

/// Enlarge `p`, which lies over `over` (x, y, width, height), into the part
/// `at` of a picture. `put(row, enlarged row)` receives it line by line.
fn enlarge(p: &Image, over: [f64; 4], at: Rect, mut put: impl FnMut(usize, &[f32])) {
    let place = |i: usize, a: f64, len: f64, n: usize| (i as f64 + 0.5 - a) / len * n as f64 - 0.5;
    let xs: Vec<([usize; 4], [f32; 4])> = (0..at[2]).map(|i| {
        let (n, t) = near(place(at[0] + i, over[0], over[2], p.w), p.w);
        (n.map(|v| v * 3), bspline(t))
    }).collect();
    let mut line = vec![0f32; p.w * 3];
    let mut row = vec![0f32; at[2] * 3];
    let (lo, hi) = (xs[0].0[0], xs[at[2] - 1].0[3] + 3);
    for j in 0..at[3] {
        let (n, t) = near(place(at[1] + j, over[1], over[3], p.h), p.h);
        let k = bspline(t);
        let r = n.map(|v| &p.d[v * p.w * 3 + lo..v * p.w * 3 + hi]);
        for (i, l) in line[lo..hi].iter_mut().enumerate() {
            *l = r[0][i] * k[0] + r[1][i] * k[1] + r[2][i] * k[2] + r[3][i] * k[3];
        }
        for (o, (n, k)) in row.chunks_exact_mut(3).zip(&xs) {
            for c in 0..3 {
                o[c] = line[n[0] + c] * k[0] + line[n[1] + c] * k[1] + line[n[2] + c] * k[2] + line[n[3] + c] * k[3];
            }
        }
        put(j, &row);
    }
}

// ---- the toy lens ---------------------------------------------------------------

/// Half the size, each pixel blurred with its neighbours.
fn halve(p: &Image) -> Image {
    let (w, h) = (p.w.div_ceil(2), p.h.div_ceil(2));
    let k = [0.125f32, 0.375, 0.375, 0.125];
    let at = |i: usize, n: usize| -> [usize; 4] { std::array::from_fn(|j| (2 * i as isize + j as isize - 1).clamp(0, n as isize - 1) as usize) };
    let mut out = Image { w, h, d: vec![0.0; w * h * 3] };
    let mut line = vec![0f32; p.w * 3];
    for y in 0..h {
        let r = at(y, p.h).map(|v| &p.d[v * p.w * 3..][..p.w * 3]);
        for i in 0..p.w * 3 {
            line[i] = r[0][i] * k[0] + r[1][i] * k[1] + r[2][i] * k[2] + r[3][i] * k[3];
        }
        for x in 0..w {
            let n = at(x, p.w);
            for c in 0..3 {
                out.d[(y * w + x) * 3 + c] = (0..4).map(|i| line[n[i] * 3 + c] * k[i]).sum();
            }
        }
    }
    out
}

/// The toy lens for one frame: its middle and half its diagonal, in pixels.
#[derive(Clone, Copy)]
struct Toy {
    s: f64,
    mid: (f64, f64),
    half: f64,
}
impl Toy {
    fn new(s: f64, r: Rect) -> Self {
        let (w, h) = (r[2] as f64, r[3] as f64);
        Toy { s, mid: (r[0] as f64 + w / 2.0, r[1] as f64 + h / 2.0), half: w.hypot(h) / 2.0 }
    }
    /// Blur at `r`, squared, as a part of half the diagonal.
    fn blur2(&self, r: f64) -> f64 {
        let t = ((r - TOY_SHARP) / (1.0 - TOY_SHARP)).max(0.0);
        (2.0 * TOY_BLUR * self.s * t.powf(1.6)).powi(2)
    }
    /// Where in the photo the light for a point of the film comes from, for each colour.
    fn from(&self, dx: f64, dy: f64, r2: f64) -> [(f64, f64); 3] {
        let k = 1.0 - TOY_BEND * self.s * (1.0 - r2);
        TOY_FRINGE.map(|f| {
            let k = k * (1.0 - f * self.s * r2);
            (self.mid.0 + dx * k, self.mid.1 + dy * k)
        })
    }
}
/// The least blur the small copy can show, in its pixels, squared: the averaging that made it, and the enlarging.
const LEAST: f64 = 1.0 / 12.0 + 1.0 / 3.0;

/// The soft part of the toy lens's picture, bent and fringed, on the small copy.
fn through_toy(p: Image, toy: Toy, fr: Rect) -> Image {
    let (w, h) = (p.w, p.h);
    let mut levels = vec![p];
    // Blur of each level, squared: made by the halving and by the sampling.
    let reach = |k: usize| if k == 0 { 0.0 } else { 0.25 * (4f64.powi(k as i32) - 1.0) + 4f64.powi(k as i32) / 3.0 };
    while reach(levels.len() - 1) < toy.blur2(1.1) * toy.half * toy.half {
        levels.push(halve(levels.last().unwrap()));
    }
    let mut out = Image { w, h, d: vec![0.0; w * h * 3] };
    let edge = 3; // what the enlarging may touch beyond the frame
    for y in fr[1].saturating_sub(edge)..(fr[1] + fr[3] + edge).min(h) {
        for x in fr[0].saturating_sub(edge)..(fr[0] + fr[2] + edge).min(w) {
            let (dx, dy) = (x as f64 + 0.5 - toy.mid.0, y as f64 + 0.5 - toy.mid.1);
            let r2 = (dx * dx + dy * dy) / (toy.half * toy.half);
            let want = (toy.blur2(r2.sqrt()) * toy.half * toy.half - LEAST).max(0.0);
            let k = (0..levels.len() - 1).rfind(|&k| reach(k) <= want).unwrap_or(0);
            let t = if levels.len() == 1 { 0.0 } else { ((want - reach(k)) / (reach(k + 1) - reach(k))).min(1.0) as f32 };
            let o = &mut out.d[(y * w + x) * 3..][..3];
            for (c, (u, v)) in toy.from(dx, dy, r2).into_iter().enumerate() {
                let at = |k: usize| {
                    let (l, z) = (&levels[k], (1 << k) as f64);
                    sample(&l.d, l.w, l.h, c, u / z - 0.5, v / z - 0.5, if k == 0 { catmull } else { bspline })
                };
                o[c] = (at(k) * (1.0 - t) + if t > 0.0 { at(k + 1) * t } else { 0.0 }).max(0.0);
            }
        }
    }
    out
}

// ---- light leaks --------------------------------------------------------------------

fn random(state: &mut u32) -> f64 {
    *state = state.wrapping_add(0x6D2B_79F5);
    let mut t = *state;
    t = (t ^ (t >> 15)).wrapping_mul(t | 1);
    t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
    (t ^ (t >> 14)) as f64 / 4_294_967_296.0
}

/// Light that got into the camera at the edges, for a frame of w to h, in greys.
/// Deep in the film only red is left of it; close to the gap it is yellow.
/// Up to half strength it stays at the edges, at full strength it floods the frame:
/// it gets brighter, reaches further and spreads, never less anywhere.
pub fn leak(w: usize, h: usize, strength: f64, seed: u32) -> Image {
    let long = w.max(h) as f64;
    let (nw, nh) = ((w as f64 / long * 256.0).round() as usize, (h as f64 / long * 256.0).round() as usize);
    let mut s = seed.wrapping_mul(2_654_435_761);
    let count = 1 + (random(&mut s) * 2.6) as usize;
    let first = (random(&mut s) * 4.0) as usize;
    let gaps: Vec<[f64; 6]> = (0..count).map(|i| {
        let edge = (first + i * (1 + (random(&mut s) * 2.0) as usize)) % 4;
        let long = random(&mut s) < 0.35; // along the whole side, or a spot
        let wide = if long { 0.5 + 0.6 * random(&mut s) } else { 0.08 + 0.2 * random(&mut s) };
        [edge as f64, 0.1 + 0.8 * random(&mut s), wide, 0.045 + 0.035 * random(&mut s), if i == 0 { 1.0 } else { 0.3 + 0.6 * random(&mut s) }, 0.6 * (random(&mut s) - 0.5)]
    }).collect();
    let top = 2f64.powf(5.0 * strength) - 1.0;
    let flood = strength.powi(4); // 6% at half strength
    let mut out = Image { w: nw, h: nh, d: Vec::with_capacity(nw * nh * 3) };
    let (rw, rh) = (w as f64 / long, h as f64 / long);
    let short = rw.min(rh);
    for y in 0..nh {
        for x in 0..nw {
            let (u, v) = ((x as f64 + 0.5) / nw as f64 * rw, (y as f64 + 0.5) / nh as f64 * rh);
            let mut rgb = [0f64; 3];
            for &[edge, along, wide, deep, bright, lean] in &gaps {
                let (into, side, len) = match edge as usize { 0 => (v, u, rw), 1 => (rw - u, v, rh), 2 => (rh - v, u, rw), _ => (u, v, rh) };
                let a = (side - along * len - lean * into) / ((wide + 0.8 * flood) * (1.0 + 1.5 * into)); // it spreads, and may come in at a slant
                let k = bright * (-a * a).exp();
                for (c, (part, depth)) in [(1.0, 1.0), (0.42, 0.62), (0.1, 0.42)].into_iter().enumerate() {
                    let t = into / short / ((deep + 0.32 * flood) * depth);
                    rgb[c] += k * part * (-t * t).exp();
                }
            }
            out.d.extend(rgb.map(|v| (v * top) as f32));
        }
    }
    out
}

// ---- all together ----------------------------------------------------------------------

/// The camera, ready to give any part of the picture on the film.
pub struct Camera {
    set: Settings,
    soft: Option<Image>,
    leak: Option<Image>,
    /// What `soft` and `leak` were made for.
    made: Option<(Lens, bool, (usize, usize), (usize, usize))>,
    made_leak: Option<(f64, u32, usize, usize)>,
}

impl Default for Camera {
    fn default() -> Self {
        Camera { set: Settings { lens: Lens::None, square: false, leak: 0.0, seed: 1, grey: 0.184 }, soft: None, leak: None, made: None, made_leak: None }
    }
}

impl Camera {
    /// New settings. True if `prepare` has to be called before `region`.
    pub fn set(&mut self, s: Settings, small: (usize, usize), full: (usize, usize)) -> bool {
        self.set = s;
        let f = frame(full.0, full.1, self.set.square);
        let l = (self.set.leak, self.set.seed, f[2], f[3]);
        if self.set.leak <= 0.0 {
            (self.leak, self.made_leak) = (None, None);
        } else if self.made_leak != Some(l) {
            self.leak = Some(leak(f[2], f[3], l.0, l.1));
            self.made_leak = Some(l);
        }
        if self.set.lens == Lens::None {
            (self.soft, self.made) = (None, None);
            return false;
        }
        self.made != Some(self.key(small, full))
    }
    fn key(&self, small: (usize, usize), full: (usize, usize)) -> (Lens, bool, (usize, usize), (usize, usize)) {
        // The crop does not matter to the pinhole: it only cuts its picture.
        (self.set.lens, self.set.square && matches!(self.set.lens, Lens::Toy(_)), small, full)
    }
    /// `small`: the photo at the size of the preview. `full`: its real size.
    pub fn prepare(&mut self, small: Image, full: (usize, usize)) {
        let size = (small.w, small.h);
        self.soft = None;
        self.soft = match self.set.lens {
            Lens::None => None,
            Lens::Pinhole { focal35, size } => {
                let (f, d) = pinhole(full.0, full.1, focal35, size);
                Some(through_hole(&small, full, f, d))
            }
            Lens::Toy(s) => {
                let f = frame(small.w, small.h, self.set.square);
                Some(through_toy(small, Toy::new(s, f), f))
            }
        };
        self.made = Some(self.key(size, full));
    }

    /// The part of a photo of w x h pixels that `region` needs to see. Empty
    /// if none. The photo may be the full one or the small copy.
    pub fn needs(&self, w: usize, h: usize, at: Rect) -> Option<Rect> {
        let f = frame(w, h, self.set.square);
        let at = [at[0] + f[0], at[1] + f[1], at[2], at[3]];
        let s = match self.set.lens {
            Lens::None => return Some(at),
            Lens::Pinhole { .. } => return None,
            Lens::Toy(s) => s,
        };
        let (toy, scale) = (Toy::new(s, f), self.scale(w, h));
        let sharp = self.sharp(&toy, scale);
        // Only the middle, as far as it is sharp.
        let cut = |a: usize, n: usize, mid: f64| {
            let (a, b) = ((a as f64).max(mid - sharp).floor(), ((a + n) as f64).min(mid + sharp).ceil());
            (b > a).then_some((a - mid, b - mid))
        };
        let (xs, ys) = (cut(at[0], at[2], toy.mid.0)?, cut(at[1], at[3], toy.mid.1)?);
        let nearest = |(a, b): (f64, f64)| if a > 0.0 { a } else if b < 0.0 { b } else { 0.0 };
        if nearest(xs).hypot(nearest(ys)) > sharp {
            return None;
        }
        // Everything comes from between here and a little closer to the middle.
        let k = (1.0 - TOY_BEND * s) * (1.0 - TOY_FRINGE[2] * s);
        let span = |(a, b): (f64, f64), mid: f64, n: usize| {
            let lo = mid + a.min(a * k) - 3.0;
            let hi = mid + b.max(b * k) + 3.0;
            (lo.max(0.0) as usize, (hi.ceil() as usize).min(n))
        };
        let ((x0, x1), (y0, y1)) = (span(xs, toy.mid.0, w), span(ys, toy.mid.1, h));
        Some([x0, y0, x1 - x0, y1 - y0])
    }
    /// Pixels of a photo of this size for one of the small copy.
    fn scale(&self, w: usize, h: usize) -> f64 {
        self.soft.as_ref().map_or(1.0, |s| w.max(h) as f64 / s.w.max(s.h) as f64)
    }
    /// How far from the middle the photo's own pixels are still seen.
    fn sharp(&self, toy: &Toy, scale: f64) -> f64 {
        let full = |r: f64| toy.blur2(r) * toy.half * toy.half >= LEAST * scale * scale;
        let (mut a, mut b) = (0.0, 1.5);
        if !full(b) {
            return toy.half * 1.01;
        }
        for _ in 0..40 {
            let m = (a + b) / 2.0;
            if full(m) { b = m } else { a = m }
        }
        b * toy.half
    }

    /// The light on the film, for a part of the frame. `src` holds what `needs` asked for.
    pub fn region(&self, w: usize, h: usize, at: Rect, mut src: Vec<f32>, has: Rect) -> Vec<f32> {
        let f = frame(w, h, self.set.square);
        let whole = [at[0] + f[0], at[1] + f[1], at[2], at[3]];
        let n = at[2];
        let mut out = if let Some(p) = &self.soft {
            let mut o = vec![0f32; at[2] * at[3] * 3];
            enlarge(p, [0.0, 0.0, w as f64, h as f64], whole, |j, row| o[j * n * 3..][..n * 3].copy_from_slice(row));
            o
        } else {
            std::mem::take(&mut src)
        };
        match self.set.lens {
            Lens::None => {}
            Lens::Pinhole { focal35, size } => {
                // The cosine-fourth law: the hole looks smaller from the side, the film is
                // further away and the light falls on it at a slant.
                let (dist, _) = pinhole(w, h, focal35, size);
                let k = (FILM_MM / w.max(h) as f64 / dist).powi(2);
                let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
                for (j, row) in out.chunks_exact_mut(n * 3).enumerate() {
                    let dy = (whole[1] + j) as f64 + 0.5 - cy;
                    for (i, o) in row.chunks_exact_mut(3).enumerate() {
                        let dx = (whole[0] + i) as f64 + 0.5 - cx;
                        let g = (1.0 / (1.0 + (dx * dx + dy * dy) * k).powi(2)) as f32;
                        o.iter_mut().for_each(|v| *v = v.max(0.0) * g);
                    }
                }
            }
            Lens::Toy(s) => {
                let (toy, scale) = (Toy::new(s, f), self.scale(w, h));
                let (least, r_sharp) = (LEAST * scale * scale / (toy.half * toy.half), if has[2] > 0 { self.sharp(&toy, scale) / toy.half } else { 0.0 });
                // How much of the soft picture is seen, and darkness, both by r squared.
                let soft: Vec<f32> = (0..=4096).map(|i| (toy.blur2((i as f64 / 4000.0).sqrt()) / least).min(1.0) as f32).collect();
                let dark: Vec<f32> = (0..=1024).map(|i| 2f64.powf(-TOY_DARK * s * (i as f64 / 1000.0).powf(1.2)) as f32).collect();
                for (j, row) in out.chunks_exact_mut(n * 3).enumerate() {
                    let dy = (whole[1] + j) as f64 + 0.5 - toy.mid.1;
                    for (i, o) in row.chunks_exact_mut(3).enumerate() {
                        let dx = (whole[0] + i) as f64 + 0.5 - toy.mid.0;
                        let r2 = (dx * dx + dy * dy) / (toy.half * toy.half);
                        if r2 < r_sharp * r_sharp {
                            let q = (r2 * 4000.0).min(4095.0) as f32;
                            let k = q as u32 as usize;
                            let t = soft[k] + (soft[k + 1] - soft[k]) * q.fract();
                            for (c, (u, v)) in toy.from(dx, dy, r2).into_iter().enumerate() {
                                let own = sample(&src, has[2], has[3], c, u - 0.5 - has[0] as f64, v - 0.5 - has[1] as f64, catmull);
                                o[c] = o[c] * t + own.max(0.0) * (1.0 - t);
                            }
                        }
                        let q = (r2 * 1000.0).min(1023.0) as f32;
                        let (k, t) = (q as usize, q.fract());
                        let g = dark[k] * (1.0 - t) + dark[k + 1] * t;
                        o.iter_mut().for_each(|v| *v *= g);
                    }
                }
            }
        }
        if let Some(l) = &self.leak {
            let grey = self.set.grey as f32;
            enlarge(l, [0.0, 0.0, f[2] as f64, f[3] as f64], at, |j, row| {
                for (o, v) in out[j * n * 3..][..n * 3].iter_mut().zip(row) {
                    *o += v * grey;
                }
            });
        }
        out
    }
}
