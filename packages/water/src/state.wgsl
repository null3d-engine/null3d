// The water state grid: a world-anchored field that keeps short ripples, boat wakes, falling-water
// pushes and drifting foam from frame to frame. One run advances the damped wave equation for the
// surface height and vertical velocity, advects foam along the current, decays it and injects what
// the frame's pushes ask for. The state is one texel of four numbers: height in meters, vertical
// velocity in meters a second, foam thickness and foam age in seconds.
//
// The block between the solver markers is byte for byte the same as the one in `state.fallback.wgsl`,
// which draws the WebGL2 fragment form. A test compares them and fails when one is edited alone.
//
// The push list arrives as a small texture of two texels for each push: the place as a share of the box,
// radius and acceleration, then two spare numbers, the foam strength and an impulse mark. The current arrives
// as a small texture whose red and green hold its velocity along x and z.
struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var output: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var history: texture_2d_array<f32>;
@group(1) @binding(0) var flow: texture_2d_array<f32>;
@group(1) @binding(1) var pushes: texture_2d_array<f32>;

/// The state of one texel of the run before, in the grid's own rows.
fn state_read(at: vec2i) -> vec4f {
    return textureLoad(history, at, 0, 0);
}

/// One texel of the current map. The pass's last value vector holds the texture layers, its last
/// number for the first texture and its third for the second.
fn flow_read(at: vec2i) -> vec4f {
    let layer = i32(block.u7.w);
    if (layer < 0) { return vec4f(0.0); }
    return textureLoad(flow, at, layer, 0);
}

/// One texel of the push list.
fn push_read(at: vec2i) -> vec4f {
    let layer = i32(block.u7.z);
    if (layer < 0) { return vec4f(0.0); }
    return textureLoad(pushes, at, layer, 0);
}

// <water-state-solver>
/// The seconds over which the foam's thickness halves when nothing feeds it.
const STATE_FOAM_HALF_LIFE: f32 = 6.0;
/// The most foam age the field keeps, in seconds, so half precision never runs away.
const STATE_AGE_LIMIT: f32 = 60.0;
/// The share of a push's falloff at its edge, in the smooth bump that reaches one at its middle.
const STATE_FOAM_FRESH: f32 = 0.01;
/// The texels at the grid's border over which a wave fades to nothing, so the box does not reflect.
const STATE_EDGE_TEXELS: f32 = 6.0;

/// One texel's state: the surface height, its vertical velocity, the foam thickness and its age.
struct GridState {
    height: f32,
    velocity: f32,
    foam: f32,
    age: f32,
}

/// The box, timestep and settings that one run reads from the pass's values.
struct GridBox {
    origin: vec2f,
    size: vec2f,
    cell: vec2f,
    dt: f32,
    speed2: f32,
    damping: f32,
    foamDecay: f32,
    flowOn: f32,
    pushCount: i32,
}

/// The box and settings from the pass's three value vectors.
fn grid_box(u0: vec4f, u1: vec4f, u2: vec4f) -> GridBox {
    return GridBox(
        u0.xy,
        u0.zw,
        u1.xy,
        u1.z,
        u1.w,
        u2.x,
        u2.y,
        u2.z,
        i32(u2.w + 0.5),
    );
}

/// A texel's state, with a coordinate outside the grid reading the nearest inside one.
fn grid_texel(at: vec2i, size: vec2u) -> GridState {
    let texel = state_read(clamp(at, vec2i(0), vec2i(size) - vec2i(1)));
    return GridState(texel.r, texel.g, texel.b, texel.a);
}

/// The share of the state that survives at a texel: zero on the border and one six texels in.
fn grid_fade(at: vec2i, size: vec2u) -> f32 {
    let left = f32(at.x);
    let right = f32(i32(size.x) - 1 - at.x);
    let down = f32(at.y);
    let up = f32(i32(size.y) - 1 - at.y);
    let border = min(min(left, right), min(down, up));
    let t = clamp(border / STATE_EDGE_TEXELS, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

/// The current at a world point, from the flow texture. A world place maps to the nearest flow
/// texel; a box without a flow map reads nothing, and the caller skips this.
fn grid_flow(p: vec2f, box: GridBox) -> vec2f {
    let dims = vec2i(textureDimensions(flow).xy);
    let uv = (p - box.origin) / box.size;
    let at = clamp(vec2i(floor(uv * vec2f(dims))), vec2i(0), dims - vec2i(1));
    return flow_read(at).rg;
}

/// The push list at a world point: the acceleration along the height's velocity, the foam it feeds
/// and the fresh foam share that resets the foam's age.
fn grid_pushes(p: vec2f, box: GridBox) -> vec3f {
    var accel = 0.0;
    var foam = 0.0;
    for (var i = 0; i < box.pushCount; i = i + 1) {
        let a = push_read(vec2i(i * 2, 0));
        let b = push_read(vec2i(i * 2 + 1, 0));
        let radius = max(a.z, 1e-3);
        let distance = length(p - (box.origin + a.xy * box.size));
        let w = clamp(1.0 - distance / radius, 0.0, 1.0);
        let fall = w * w * (3.0 - 2.0 * w);
        accel += a.w * fall;
        foam = max(foam, b.z * fall);
    }
    let fresh = select(0.0, foam, foam > STATE_FOAM_FRESH);
    return vec3f(accel, foam, fresh);
}

/// Bilinear state at a fractional texel coordinate, with the edges clamped.
fn grid_sample(pos: vec2f, size: vec2u) -> vec4f {
    let base = vec2i(floor(pos));
    let f = fract(pos);
    let a = grid_texel(base, size);
    let b = grid_texel(base + vec2i(1, 0), size);
    let c = grid_texel(base + vec2i(0, 1), size);
    let d = grid_texel(base + vec2i(1, 1), size);
    let x0 = vec4f(
        mix(a.height, b.height, f.x),
        mix(a.velocity, b.velocity, f.x),
        mix(a.foam, b.foam, f.x),
        mix(a.age, b.age, f.x),
    );
    let x1 = vec4f(
        mix(c.height, d.height, f.x),
        mix(c.velocity, d.velocity, f.x),
        mix(c.foam, d.foam, f.x),
        mix(c.age, d.age, f.x),
    );
    return vec4f(
        mix(x0.x, x1.x, f.y),
        mix(x0.y, x1.y, f.y),
        mix(x0.z, x1.z, f.y),
        mix(x0.w, x1.w, f.y),
    );
}

/// One run of the state at a texel.
fn grid_step(at: vec2i, size: vec2u, box: GridBox) -> GridState {
    let center = grid_texel(at, size);
    let p = box.origin + (vec2f(at) + vec2f(0.5)) * box.cell;
    let left = grid_texel(at - vec2i(1, 0), size).height;
    let right = grid_texel(at + vec2i(1, 0), size).height;
    let down = grid_texel(at - vec2i(0, 1), size).height;
    let up = grid_texel(at + vec2i(0, 1), size).height;
    let lap = (left + right - 2.0 * center.height) / (box.cell.x * box.cell.x)
        + (down + up - 2.0 * center.height) / (box.cell.y * box.cell.y);
    let push = grid_pushes(p, box);
    var velocity = center.velocity + (box.speed2 * lap - box.damping * center.velocity) * box.dt
        + push.x * box.dt;
    var height = center.height + velocity * box.dt;
    var foam = center.foam;
    var age = center.age;
    if (box.flowOn > 0.5) {
        let current = grid_flow(p, box);
        let source = vec2f(at) - current * box.dt / box.cell;
        let carried = grid_sample(source, size);
        foam = carried.z;
        age = carried.w;
    }
    foam = max(foam - box.foamDecay * foam * box.dt, 0.0);
    age = min(age + box.dt, STATE_AGE_LIMIT);
    if (push.y > STATE_FOAM_FRESH) {
        foam = max(foam, push.y);
        age = 0.0;
    }
    foam = clamp(foam, 0.0, 1.0);
    let fade = grid_fade(at, size);
    height *= fade;
    velocity *= fade;
    foam *= fade;
    return GridState(height, velocity, foam, age);
}
// </water-state-solver>

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2u(block.drawn.xy);
    if (id.x >= size.x || id.y >= size.y) { return; }
    let box = grid_box(block.u0, block.u1, block.u2);
    let next = grid_step(vec2i(id.xy), size, box);
    textureStore(output, vec2i(id.xy), 0, vec4f(next.height, next.velocity, next.foam, next.age));
}
