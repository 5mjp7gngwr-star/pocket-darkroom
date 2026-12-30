// From spektrafilm-rs (GPL-3.0, github.com/turbasvin/spektrafilm-rs), modified
// for Pocket Darkroom: spectra packed into vec4 tables (fewer bindings and
// loads), illuminant and paper sensitivity pre-multiplied.
//
// Film CMY density -> spectral transmittance -> print log exposure.
struct Params {
    n_pixels: u32,
    n_wl: u32,
    norm: f32,
    _pad: f32,
    preflash: vec4<f32>,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> cmy: array<f32>;
@group(0) @binding(2) var<storage, read> dyes: array<vec4<f32>>;  // C, M, Y, base
@group(0) @binding(3) var<storage, read> light: array<vec4<f32>>; // illuminant * sensitivity
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.n_pixels { return; }
    let i = gid.x * 3u;
    let d = vec4<f32>(cmy[i], cmy[i + 1u], cmy[i + 2u], 1.0);
    var raw = vec3<f32>(0.0);
    for (var w = 0u; w < p.n_wl; w++) {
        raw += exp2(-3.321928094887362 * dot(d, dyes[w])) * light[w].xyz;
    }
    raw = max(raw * p.norm + p.preflash.xyz, vec3<f32>(0.0)) + 1e-10;
    let l = log2(raw) * 0.30102999566398120;
    output[i] = l.x;
    output[i + 1u] = l.y;
    output[i + 2u] = l.z;
}
