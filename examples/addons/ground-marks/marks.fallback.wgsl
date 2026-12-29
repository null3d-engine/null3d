// The marks in their WebGL2 form: the fragment shader that a device without compute shaders runs in
// place of `marks.wgsl`. It reads the map of the run before as the pass's input image and writes the
// same numbers. The block between the markers is byte for byte that of `marks.wgsl`.

struct Uniforms {
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: f32,
}

var start: texture_2d<f32>;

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

fn effect(input: EffectInput) -> vec4f {
    // The image counts its rows from the bottom, and the map from the square's -z side.
    let share = vec2f(input.uv.x, 1.0 - input.uv.y);
    let place = uniforms.u0.xy + (share - 0.5) * uniforms.u0.z;
    var state = max(input.color.xy - uniforms.u0.w, vec2f(0.0));
    state = mark_press(state, place, uniforms.u1, uniforms.u5.x, uniforms.u6.x);
    state = mark_press(state, place, uniforms.u2, uniforms.u5.y, uniforms.u6.y);
    state = mark_press(state, place, uniforms.u3, uniforms.u5.z, uniforms.u6.z);
    state = mark_press(state, place, uniforms.u4, uniforms.u5.w, uniforms.u6.w);
    if (uniforms.u7 > 0.0) {
        // A map that has not reached the GPU yet reads as white, and the map's own blue is 0.
        let before = textureLoad(start, vec2i(floor(share * input.size)), 0);
        state = max(state, before.xy * step(before.z, 0.5));
    }
    return vec4f(state, 0.0, 1.0);
}
