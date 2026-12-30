//! Camera RGB -> linear ProPhoto, following the DNG specification (chapter 6).
pub type M3 = [[f64; 3]; 3];

pub fn mul(a: &M3, b: &M3) -> M3 {
    let mut o = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            o[i][j] = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    o
}
pub fn apply(m: &M3, v: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|i| m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2])
}
pub fn diag(v: [f64; 3]) -> M3 {
    [[v[0], 0.0, 0.0], [0.0, v[1], 0.0], [0.0, 0.0, v[2]]]
}
pub fn inv(m: &M3) -> Option<M3> {
    let c = |a: usize, b: usize, c: usize, d: usize| m[a][b] * m[c][d] - m[a][d] * m[c][b];
    let det = m[0][0] * c(1, 1, 2, 2) - m[0][1] * c(1, 0, 2, 2) + m[0][2] * c(1, 0, 2, 1);
    if det.abs() < 1e-12 {
        return None;
    }
    let k = 1.0 / det;
    Some([
        [c(1, 1, 2, 2) * k, -c(0, 1, 2, 2) * k, c(0, 1, 1, 2) * k],
        [-c(1, 0, 2, 2) * k, c(0, 0, 2, 2) * k, -c(0, 0, 1, 2) * k],
        [c(1, 0, 2, 1) * k, -c(0, 0, 2, 1) * k, c(0, 0, 1, 1) * k],
    ])
}

/// XYZ (D50) -> linear ProPhoto RGB.
pub const XYZ_TO_PROPHOTO: M3 = [
    [1.3459433, -0.2556075, -0.0511118],
    [-0.5445989, 1.5081673, 0.0205351],
    [0.0, 0.0, 1.2118128],
];
const BRADFORD: M3 = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
const D50: [f64; 3] = [0.96422, 1.0, 0.82521];

fn illuminant_kelvin(code: u32) -> f64 {
    match code {
        17 | 3 => 2856.0, // Standard A, tungsten
        18 => 4874.0,
        19 => 6774.0,
        20 => 5503.0,
        21 => 6504.0,
        22 => 7504.0,
        23 => 5003.0,
        24 => 3200.0,
        2 | 12..=16 => 4200.0,
        _ => 5500.0,
    }
}

/// McCamy's approximation, good enough to weight two calibration matrices.
fn kelvin(x: f64, y: f64) -> f64 {
    let n = (x - 0.3320) / (0.1858 - y);
    (449.0 * n * n * n + 3525.0 * n * n + 6823.3 * n + 5520.33).clamp(1500.0, 25000.0)
}

fn mix(t: f64, a: &M3, b: &M3) -> M3 {
    let mut o = *a;
    for i in 0..3 {
        for j in 0..3 {
            o[i][j] = t * a[i][j] + (1.0 - t) * b[i][j];
        }
    }
    o
}

#[derive(Default, Clone)]
pub struct Calib {
    pub color: [Option<M3>; 2],
    pub forward: [Option<M3>; 2],
    pub illuminant: [u32; 2],
    pub neutral: Option<[f64; 3]>,
}

/// Matrix from *white-balanced* camera RGB to linear ProPhoto, plus the
/// camera neutral used for the balance and the estimated scene CCT.
pub fn camera_to_prophoto(c: &Calib) -> Result<(M3, [f64; 3], f64), String> {
    let cm1 = c.color[0].ok_or("DNG has no ColorMatrix1")?;
    let (t1, t2) = (illuminant_kelvin(c.illuminant[0]), illuminant_kelvin(c.illuminant[1]));
    // Weight of matrix 1, linear in 1/T between the two calibration points.
    let weight = |t: f64| -> f64 {
        if c.color[1].is_none() || (t1 - t2).abs() < 1.0 {
            return 1.0;
        }
        ((1.0 / t - 1.0 / t2) / (1.0 / t1 - 1.0 / t2)).clamp(0.0, 1.0)
    };
    let cm_at = |t: f64| c.color[1].map_or(cm1, |cm2| mix(weight(t), &cm1, &cm2));
    let neutral = match c.neutral {
        Some(n) if n.iter().all(|&v| v > 0.0) => n,
        _ => {
            let n = apply(&cm_at(5003.0), D50);
            n.map(|v| v / n[1])
        }
    };
    // The neutral determines the white point, which determines the matrix.
    let mut t = 5000.0;
    let mut white = D50;
    for _ in 0..30 {
        let v = apply(&inv(&cm_at(t)).ok_or("singular ColorMatrix")?, neutral);
        white = v.map(|a| a / v[1]);
        let s: f64 = white.iter().sum();
        let next = kelvin(white[0] / s, white[1] / s);
        if (next - t).abs() < 0.5 {
            break;
        }
        t = next;
    }
    let to_xyz_d50 = if let Some(f1) = c.forward[0] {
        c.forward[1].map_or(f1, |f2| mix(weight(t), &f1, &f2))
    } else {
        let (s, d) = (apply(&BRADFORD, white), apply(&BRADFORD, D50));
        let cat = mul(&inv(&BRADFORD).unwrap(), &mul(&diag([d[0] / s[0], d[1] / s[1], d[2] / s[2]]), &BRADFORD));
        let cam_to_xyz = mul(&inv(&cm_at(t)).unwrap(), &diag(neutral));
        // Normalise so balanced white (1,1,1) lands exactly on D50, Y = 1.
        let m = mul(&cat, &cam_to_xyz);
        let y = apply(&m, [1.0; 3])[1];
        m.map(|r| r.map(|v| v / y))
    };
    Ok((mul(&XYZ_TO_PROPHOTO, &to_xyz_d50), neutral, t))
}
