// dst = keep * dst + weight * src
struct Params {
    n_pixels: u32,
    keep: f32,
    _pad0: u32,
    _pad1: u32,
    weight: vec4<f32>,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.n_pixels { return; }
    let i = gid.x * 3u;
    var s = vec3<f32>(src[i], src[i + 1u], src[i + 2u]) * p.weight.xyz;
    if p.keep != 0.0 {
        s += p.keep * vec3<f32>(dst[i], dst[i + 1u], dst[i + 2u]);
    }
    dst[i] = s.x;
    dst[i + 1u] = s.y;
    dst[i + 2u] = s.z;
}
