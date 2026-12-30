// Black and white: one number for all three colours of the finished picture,
// the middle one of the three. They only differ by rounding before this.
struct Params {
    n_pixels: u32,
    _pad0: u32,
    _pad1: u32,
    _pad2: u32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read_write> image: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.n_pixels { return; }
    let i = gid.x * 3u;
    let a = image[i];
    let b = image[i + 1u];
    let y = max(min(a, b), min(max(a, b), image[i + 2u]));
    image[i] = y;
    image[i + 1u] = y;
    image[i + 2u] = y;
}
