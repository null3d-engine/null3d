// The marks that feet and wheels leave in soft ground, as a map from above of a square of it. Each run
// reads the map that the run before wrote, lets the marks heal a little, and presses up to four new
// ones. The first row lies at the square's -z side.
//
// The block between the markers is byte for byte that of `marks.fallback.wgsl`, which a test
// compares. The values keep their positions there too.

struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    // The square's middle in x and z, its side in meters, and how much the marks heal in this run.
    u0: vec4f,
    // The middle lines of four marks, then their radii, and their depths with their ribs.
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    // 1 while the marks of the start are pressed, and the layer of their map in the last number.
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var output: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var history: texture_2d_array<f32>;
@group(1) @binding(0) var start: texture_2d_array<f32>;

// <ground-marks>
/// How far apart the ribs of a tire's tread stand, in meters.
const MARK_RIBS: f32 = 0.055;

/// Presses one mark into the ground's state and gives the state after it. The state holds how deep
/// the ground lies under its level and how high the pushed-up rim stands over it, both in meters.
/// `line` is the mark's middle line in the world: a sole from heel to toe, or the way that a wheel
/// rolled since a few frames. `ribs` is the count of tread ribs that the wheel laid before the line
/// starts. The deeper of two marks stays, so a mark that a frame presses twice looks the same.
/// `press` holds the depth in tenths of a millimeter as its whole part, and the ribs as its
/// fraction, which is 0 for a smooth mark.
fn mark_press(state: vec2f, place: vec2f, line: vec4f, radius: f32, press: f32) -> vec2f {
    if (radius <= 0.0) { return state; }
    let depth = floor(press) * 1e-4;
    let ribs = fract(press);
    let way = line.zw - line.xy;
    let long = length(way);
    let ahead = dot(place - line.xy, way) / max(long, 1e-5);
    let off = place - line.xy - way * (clamp(ahead, 0.0, long) / max(long, 1e-5));
    let away = length(off) / radius;
    if (away >= 1.8) { return state; }
    var cut = depth * (1.0 - smoothstep(0.7, 1.0, away));
    if (ribs > 0.0) {
        let across = fract(ribs + ahead / MARK_RIBS) - 0.5;
        cut *= 0.62 + 0.38 * smoothstep(0.1, 0.22, abs(across));
    }
    // The ground that a mark displaces stands up beside it, but not inside a mark that is there.
    let beside = smoothstep(0.9, 1.15, away) * (1.0 - smoothstep(1.15, 1.8, away));
    let free = 1.0 - clamp(state.x / max(0.3 * depth, 1e-5), 0.0, 1.0);
    let rim = max(state.y * smoothstep(0.85, 1.05, away), 0.32 * depth * beside * free);
    return vec2f(max(state.x, cut), rim);
}
// </ground-marks>

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) id: vec3u) {
    if (any(vec2f(id.xy) >= block.drawn.xy)) { return; }
    let share = (vec2f(id.xy) + 0.5) / block.drawn.xy;
    let place = block.u0.xy + (share - 0.5) * block.u0.z;
    var state = max(textureLoad(history, vec2i(id.xy), id.z, 0).xy - block.u0.w, vec2f(0.0));
    state = mark_press(state, place, block.u1, block.u5.x, block.u6.x);
    state = mark_press(state, place, block.u2, block.u5.y, block.u6.y);
    state = mark_press(state, place, block.u3, block.u5.z, block.u6.z);
    state = mark_press(state, place, block.u4, block.u5.w, block.u6.w);
    if (block.u7.x > 0.0 && block.u7.w >= 0.0) {
        state = max(state, textureLoad(start, vec2i(id.xy), i32(block.u7.w), 0).xy);
    }
    textureStore(output, id.xy, id.z, vec4f(state, 0.0, 1.0));
}
