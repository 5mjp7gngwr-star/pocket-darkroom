// From spektrafilm-rs (GPL-3.0, github.com/turbasvin/spektrafilm-rs), modified
// for Pocket Darkroom: noise keyed on the position in the whole image so tiles
// agree. Requires rng.wgsl. Lognormal viewing-glare field.
struct Params {
    width: u32,
    height: u32,
    origin_x: u32,
    origin_y: u32,
    image_w: u32,
    seed: u32,
    mu: f32,
    sigma: f32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
    if gid.x >= p.width * p.height { return; }
    let x = gid.x % p.width + p.origin_x;
    let y = gid.x / p.width + p.origin_y;
    var rng = splitmix32(splitmix32(y * p.image_w + x + 1u) ^ splitmix32(p.seed));
    let v = exp(p.mu + p.sigma * standard_normal(&rng));
    let i = gid.x * 3u;
    output[i] = v;
    output[i + 1u] = v;
    output[i + 2u] = v;
}
