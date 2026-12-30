// The temporal upscale, a trial behind the `upscale` word of a page's address: the frame draws a
// smaller picture whose sub-pixel offset moves each frame, and one step rebuilds the whole canvas
// from that picture and a history as large as the canvas.
//
// The steps follow the two-pass form of Snapdragon Game Super Resolution 2, with the length of the
// offsets' sequence and the texture bias that FidelityFX FSR 2 documents. The `convert` step runs at
// the render size. It keeps, for each small pixel, how its surface moved over the screen, the
// distance of the nearest surface around it, and how much a blended surface changed its color. The
// `upscale` step runs at the canvas's size, between the two steps of the final pass, so it blends
// display colors: a very bright texel weighs no more than a white one, and no exposure changes the
// history. The canvas then takes the sharpening, the color table, the outline and the dither.
//
// A sample of the smaller picture lies at the middle of its texel less the frame's offset. The nine
// samples around a canvas pixel give this frame's color there, each by a weight that falls with its
// distance. A sample that lies at the pixel's own middle counts most against the history, so over the
// sequence each canvas pixel gathers the samples that fell near it. The history's alpha holds one
// plus the weight that it gathered, so the pass that shows it reads a covered color.
//
// The history is dropped where this frame shows a surface that a nearer one hid, or where it lies
// outside the picture. It counts less where a blended surface, such as water, changed the color,
// since nothing writes how that surface moved, and less the faster a pixel moves: each lookup
// between texels softens it a little.
//
// WebGPU only, with one sample for each pixel. Both steps bind the temporal resolve's layout.
#import null3d::fullscreen::{triangle}
#import null3d::temporal::{temporal_rgb, temporal_ycocg}

/// How fast a sample's share of this frame's color falls with its squared distance from the canvas
/// pixel, counted in small pixels.
const SAMPLE_FALL: f32 = 9.0;
/// How fast a sample's weight against the history falls with its squared distance, counted in canvas
/// pixels.
const NEW_FALL: f32 = 2.0;
/// The most weight that a still pixel's history gathers.
const MOST_KEPT: f32 = 32.0;
/// How much faster the history's limit falls for each canvas pixel that the surface moved.
const MOTION_CUT: f32 = 24.0;
/// The share of the history that a wholly changed pixel gives up.
const REACTIVE_CUT: f32 = 0.5;
/// The half width of the box of colors that the history may take, in spreads of this frame's colors.
const BOX: f32 = 1.5;
/// How much nearer than this frame's surface the last frame's may lie and still count as the same.
const HIDDEN: f32 = 0.92;
/// The largest value a 16-bit float holds, for the distance of the sky.
const FARTHEST: f32 = 65000.0;

struct Block {
    /// From this frame's clip space to the last frame's, both without their offsets.
    reproject: mat4x4f,
    /// xy: the small picture's size in pixels. zw: its reciprocal.
    size: vec4f,
    /// The projection's terms that give a distance from a depth value, as in `taa.wgsl`.
    depth: vec4f,
    /// y: 1 while the history holds nothing of use, as in the first frame and after a camera cut.
    settings: vec4f,
    /// x: 1 while the frame writes the second history and the second converted target.
    parity: vec4f,
    /// Unused here.
    reactive: vec4f,
    /// xy: this frame's offset in small pixels, x to the right and y up. zw: the canvas's size.
    offset: vec4f,
}

@group(0) @binding(0) var<uniform> block: Block;
/// `convert`: the scene's color. `upscale`: the small picture's display color.
@group(0) @binding(1) var color_map: texture_2d<f32>;
/// `convert`: the scene's depth. `upscale`: the first converted target.
@group(0) @binding(2) var second_map: texture_2d<f32>;
/// `convert`: the motion target. `upscale`: the second converted target.
@group(0) @binding(3) var third_map: texture_2d<f32>;
@group(0) @binding(4) var history_a: texture_2d<f32>;
@group(0) @binding(5) var history_b: texture_2d<f32>;
@group(0) @binding(6) var history_sampler: sampler;
/// `convert`: the scene's color as the opaque pass left it.
@group(0) @binding(7) var opaque_map: texture_2d<f32>;

/// The place `texel`, held inside the small picture.
fn inside(texel: vec2i) -> vec2i {
    return clamp(texel, vec2i(0), vec2i(block.size.xy) - 1);
}

/// The offset of the frame's samples from the middles of their texels, x to the right and y down.
fn shift() -> vec2f {
    return vec2f(-block.offset.x, block.offset.y);
}

fn luma(c: vec3f) -> f32 {
    return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

/// The distance in front of the camera of a depth value.
fn distance_of(depth: f32) -> f32 {
    let d = block.depth;
    let view_z = (d.x * depth + d.y) / (d.z * depth + d.w);
    return clamp(-view_z, 1e-4, FARTHEST);
}

/// Where the point at `uv` with `depth` moved over the screen since the last frame, in texture
/// coordinates: the camera's share, and the surface's `own` move beyond it.
fn moved(uv: vec2f, depth: f32, own: vec2f) -> vec2f {
    let last = block.reproject * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
    let w = max(last.w, 1e-6);
    let then = vec2f(last.x / w * 0.5 + 0.5, 0.5 - last.y / w * 0.5);
    return uv - (then - own);
}

/// The weight of a sample in this frame's color, by its squared distance in small pixels.
fn sample_weight(away: f32) -> f32 {
    return exp(-SAMPLE_FALL * away);
}

/// The weight of a sample against the history, by its squared distance in canvas pixels.
fn new_weight(away: f32) -> f32 {
    return exp(-NEW_FALL * away);
}

/// The most weight that the history keeps where the surface moved `pixels` canvas pixels.
fn most_kept(pixels: f32) -> f32 {
    return MOST_KEPT / (1.0 + MOTION_CUT * pixels);
}

/// The display color of a texel of the small picture.
fn color_at(texel: vec2i) -> vec3f {
    return textureLoad(color_map, inside(texel), 0).rgb;
}

/// What this frame's `convert` step kept of a texel: the move, the distance and the change.
fn converted_at(texel: vec2i) -> vec4f {
    if (block.parity.x < 0.5) {
        return textureLoad(second_map, inside(texel), 0);
    }
    return textureLoad(third_map, inside(texel), 0);
}

/// The distance that the last frame's `convert` step kept of a texel.
fn last_distance_at(texel: vec2i) -> f32 {
    if (block.parity.x < 0.5) {
        return textureLoad(third_map, inside(texel), 0).z;
    }
    return textureLoad(second_map, inside(texel), 0).z;
}

/// The history at a place in canvas pixels, between its texels.
fn history_at(place: vec2f) -> vec3f {
    let uv = place / block.offset.zw;
    if (block.parity.x < 0.5) {
        return textureSampleLevel(history_b, history_sampler, uv, 0.0).rgb;
    }
    return textureSampleLevel(history_a, history_sampler, uv, 0.0).rgb;
}

/// The weight that the history's texel gathered.
fn kept_at(texel: vec2i) -> f32 {
    let place = clamp(texel, vec2i(0), vec2i(block.offset.zw) - 1);
    if (block.parity.x < 0.5) {
        return max(textureLoad(history_b, place, 0).a - 1.0, 0.0);
    }
    return max(textureLoad(history_a, place, 0).a - 1.0, 0.0);
}

/// The history at a place in canvas pixels through a Catmull-Rom filter, which keeps it sharp while
/// it moves: five reads between texels that cover the filter's sixteen but its corners.
fn sharp_history(place: vec2f) -> vec3f {
    let middle = floor(place - 0.5) + 0.5;
    let f = place - middle;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let near = middle - 1.0;
    let between = middle + w2 / w12;
    let far = middle + 2.0;
    let up = w12.x * w0.y;
    let left = w0.x * w12.y;
    let centre = w12.x * w12.y;
    let right = w3.x * w12.y;
    let down = w12.x * w3.y;
    let sum = history_at(vec2f(between.x, near.y)) * up
        + history_at(vec2f(near.x, between.y)) * left
        + history_at(between) * centre
        + history_at(vec2f(far.x, between.y)) * right
        + history_at(vec2f(between.x, far.y)) * down;
    return clamp(sum / (up + left + centre + right + down), vec3f(0.0), vec3f(1.0));
}

/// True where the last frame showed a surface at `place`, in small pixels, that does not hide one
/// `distance` away: some surface there or at the four corners around it lay about as far, or
/// farther. Each kept distance is the nearest of its own surroundings, which the offset changes from
/// frame to frame at a leaf's edge, so one texel alone would drop the history there again and again.
fn was_shown(place: vec2f, distance: f32) -> bool {
    let middle = vec2i(floor(place));
    let a = max(last_distance_at(middle + vec2i(-1, -1)), last_distance_at(middle + vec2i(1, -1)));
    let b = max(last_distance_at(middle + vec2i(-1, 1)), last_distance_at(middle + vec2i(1, 1)));
    return max(max(a, b), last_distance_at(middle)) >= distance * HIDDEN;
}

/// The canvas's color at `at`, the middle of one of its pixels, with one plus the weight that the
/// pixel has gathered in alpha.
fn upscaled(at: vec2f) -> vec4f {
    let small = block.size.xy / block.offset.zw;
    let place = at * small;
    let nearest = vec2i(floor(place - shift()));
    var sum = vec3f(0.0);
    var weights = 0.0;
    var smallest = vec3f(9.0);
    var largest = vec3f(-9.0);
    var mean = vec3f(0.0);
    var squares = vec3f(0.0);
    var spread = 0.0;
    var fresh = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let texel = nearest + vec2i(x, y);
            let away = vec2f(texel) + 0.5 + shift() - place;
            let color = color_at(texel);
            let weight = sample_weight(dot(away, away));
            // Squared display color stands in for the light, so a blend of two colors looks as an
            // edge that covers part of the pixel does.
            sum += color * color * weight;
            weights += weight;
            let apart = away / small;
            fresh = max(fresh, new_weight(dot(apart, apart)));
            let c = temporal_ycocg(color);
            smallest = min(smallest, c);
            largest = max(largest, c);
            let share = exp(-0.9 * dot(away, away));
            mean += c * share;
            squares += c * c * share;
            spread += share;
        }
    }
    let current = sqrt(sum / max(weights, 1e-6));
    if (block.settings.y > 0.5) {
        return vec4f(current, 1.0 + fresh);
    }
    let known = converted_at(nearest);
    let travel = known.xy * block.offset.zw;
    let then = at - travel;
    if (then.x < 0.0 || then.y < 0.0 || then.x >= block.offset.z || then.y >= block.offset.w) {
        return vec4f(current, 1.0 + fresh);
    }
    let limit = most_kept(length(travel));
    var kept = 0.0;
    if (was_shown(then * small, known.z)) {
        kept = min(kept_at(vec2i(floor(then))) * (1.0 - REACTIVE_CUT * known.w), limit);
    }
    // The history may take the colors that the samples around the pixel hold: a box around their
    // mean as wide as their spread allows, inside the smallest and the largest, and this frame's own color.
    mean = mean / spread;
    let wide = sqrt(max(squares / spread - mean * mean, vec3f(0.0)));
    let own = temporal_ycocg(current);
    let low = min(max(mean - wide * BOX, smallest), own);
    let high = max(min(mean + wide * BOX, largest), own);
    let history = max(
        temporal_rgb(clamp(temporal_ycocg(sharp_history(then)), low, high)),
        vec3f(0.0),
    );
    let new_share = fresh / max(kept + fresh, 1e-6);
    let blended = sqrt(mix(history * history, current * current, new_share));
    return vec4f(blended, 1.0 + min(kept + fresh, limit));
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

@fragment
fn convert(@builtin(position) at: vec4f) -> @location(0) vec4f {
    let texel = vec2i(at.xy);
    // The nearest surface around the texel gives the move: a thin leaf then takes its own history
    // with it, and so do the pixels at its edge.
    var nearest = texel;
    var depth = 0.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            let place = inside(texel + vec2i(x, y));
            let found = textureLoad(second_map, place, 0).x;
            if (found > depth) {
                depth = found;
                nearest = place;
            }
        }
    }
    let uv = (vec2f(nearest) + 0.5 + shift()) * block.size.zw;
    let own = textureLoad(third_map, nearest, 0).xy;
    let composited = textureLoad(color_map, texel, 0);
    let opaque = textureLoad(opaque_map, texel, 0);
    let changed = abs(luma(composited.rgb) - luma(opaque.rgb));
    return vec4f(moved(uv, depth, own), distance_of(depth), smoothstep(0.02, 0.1, changed));
}

@fragment
fn upscale(@builtin(position) at: vec4f) -> @location(0) vec4f {
    return upscaled(at.xy);
}
