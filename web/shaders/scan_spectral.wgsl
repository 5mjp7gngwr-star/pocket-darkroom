// From spektrafilm-rs (GPL-3.0, github.com/turbasvin/spektrafilm-rs), modified
// for Pocket Darkroom: spectra packed into vec4 tables, illuminant, observer
// and normalisation pre-multiplied. Output is left unclamped because gamut
// compression follows.
//
// Print CMY density -> spectral light -> XYZ -> linear output RGB.
struct Params {
    n_pixels: u32,
    n_wl: u32,
    _pad0: u32,
    _pad1: u32,
    xyz_to_rgb: mat3x3<f32>,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> cmy: array<f32>;
@group(0) @binding(2) var<storage, read> dyes: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> light: array<vec4<f32>>; // illuminant * CMF / norm
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.n_pixels { return; }
    let i = gid.x * 3u;
    let d = vec4<f32>(cmy[i], cmy[i + 1u], cmy[i + 2u], 1.0);
    var xyz = vec3<f32>(0.0);
    for (var w = 0u; w < p.n_wl; w++) {
        xyz += exp2(-3.321928094887362 * dot(d, dyes[w])) * light[w].xyz;
    }
    let rgb = p.xyz_to_rgb * xyz;
    output[i] = rgb.x;
    output[i + 1u] = rgb.y;
    output[i + 2u] = rgb.z;
}
