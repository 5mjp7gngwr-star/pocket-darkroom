// Copy a rectangle of src into a tightly packed dst.
struct Params {
    src_w: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    _pad0: u32,
    _pad1: u32,
    _pad2: u32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let k = ((gid.x / p.width + p.y) * p.src_w + gid.x % p.width + p.x) * 3u;
    let i = gid.x * 3u;
    dst[i] = src[k];
    dst[i + 1u] = src[k + 1u];
    dst[i + 2u] = src[k + 2u];
}
