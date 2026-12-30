// Film grain for one emulsion sublayer. Requires rng.wgsl.
//
// Statistical model: `layer_particle_model` in spektrafilm (GPL-3.0). There,
// the number of silver-halide seeds is Poisson(n / sat) and each develops with
// probability p, i.e. Binomial(Poisson(n / sat), p). That compound is exactly
// Poisson(n * p / sat), so a single draw per sublayer gives the same
// distribution. RNG helpers come from spektrafilm-rs' grain.wgsl.
//
// The random stream is keyed on the pixel's position in the whole image, so a
// pixel gets the same grain whichever tile computes it.
struct Params {
    width: u32,      // tile width
    height: u32,
    origin_x: u32,   // tile position in the image
    origin_y: u32,
    image_w: u32,
    seed: u32,
    layer: u32,
    k: u32,          // curve samples
    d_min: vec4<f32>,
    d_max: vec4<f32>,
    npp: vec4<f32>,  // particles per pixel
    unif: vec4<f32>, // .xyz grain uniformity, .w axis sign (-1 for slide film)
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> density: array<f32>;
@group(0) @binding(2) var<storage, read> axis: array<f32>;   // [k*3] ascending
@group(0) @binding(3) var<storage, read> layers: array<f32>; // [3*k*3]
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

// Density of this sublayer given the total density of the channel.
fn layer_density(x: f32, c: u32) -> f32 {
    let base = p.layer * p.k * 3u;
    let last = (p.k - 1u) * 3u + c;
    if x <= axis[c] { return layers[base + c]; }
    if x >= axis[last] { return layers[base + last]; }
    var lo = 0u;
    var hi = p.k - 1u;
    while hi - lo > 1u {
        let mid = (lo + hi) / 2u;
        if axis[mid * 3u + c] <= x { lo = mid; } else { hi = mid; }
    }
    let x0 = axis[lo * 3u + c];
    let dx = axis[lo * 3u + 3u + c] - x0;
    let y0 = layers[base + lo * 3u + c];
    if dx <= 0.0 { return y0; }
    return mix(y0, layers[base + lo * 3u + 3u + c], (x - x0) / dx);
}

fn poisson(mean: f32, state: ptr<function, u32>) -> f32 {
    if mean < 20.0 {
        // Exact: inversion of the cumulative distribution.
        let u = unit_f32(next_u32(state));
        var term = exp(-mean);
        var cdf = term;
        var n = 0.0;
        while u > cdf && n < 64.0 {
            n += 1.0;
            term *= mean / n;
            cdf += term;
        }
        return n;
    }
    // Normal with the first Cornish-Fisher (skewness) correction.
    let z = standard_normal(state);
    let s = sqrt(mean);
    return max(floor(mean + s * (z + (z * z - 1.0) / (6.0 * s)) + 0.5), 0.0);
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let x = gid.x % p.width + p.origin_x;
    let y = gid.x / p.width + p.origin_y;
    let pixel = splitmix32(y * p.image_w + x + 1u);
    for (var c = 0u; c < 3u; c++) {
        let i = gid.x * 3u + c;
        var rng = splitmix32(pixel ^ splitmix32(p.seed + p.layer * 3u + c + 0x9e3779b9u));
        let d = layer_density(density[i] * p.unif.w, c) + p.d_min[c];
        let prob = clamp(d / p.d_max[c], 1e-6, 0.999999);
        let sat = 1.0 - prob * p.unif[c] * 0.999999;
        let n = poisson(p.npp[c] / sat * prob, &rng);
        output[i] = n * p.d_max[c] / p.npp[c] * sat - p.d_min[c];
    }
}
