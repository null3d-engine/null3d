// Motion blur's steps: one triangle each over its target's drawn corner. Each pixel gathers the
// scene's color along the streaks that cross it, from the camera's motion and the surfaces' own. It
// is the reconstruction filter of McGuire, Hennessy, Bukowski and Osman (2012), with the pairs of
// mirrored taps of Jimenez (2014) and the second direction of Guertin, McGuire and Nowrouzezahrai
// (2014).
//
// - `setup` writes each pixel's streak at the render size: how far its surface moves across the
//   image while the shutter is open, in pixels, with its distance from the camera.
// - `longest` keeps the longest streak of each block of texels. It runs twice, and leaves one
//   streak for each tile of the image.
// - `spread` keeps the longest streak of each tile and its eight neighbors, so a tile knows of every
//   surface whose streak can reach it.
// - `gather` takes pairs of taps along the tile's longest streak and along the pixel's own. A tap
//   behind the pixel counts as far as the pixel's own streak reaches, and a tap in front of it as
//   far as the tap's streak reaches. So a moving surface spreads over what lies behind it, and a
//   still surface in front keeps its edge.
//
// Streaks are in pixels of the image, x to the right and y down on both GPU paths. The drawn corner
// is the image's top left on each. WebGL2 counts a texture's rows from the bottom, so its builds turn
// the rows around where a place on the image becomes a texel. A step that reads its own pixel reads
// the texel under the fragment on both.
#import null3d::fullscreen::{triangle}
#import null3d::color::{limit_hdr}

/// The shortest streak that blurs, in pixels.
const LEAST: f32 = 0.5;
/// How fast the order of two surfaces in depth settles, per share of the nearer one's distance.
const DEPTH_STEPS: f32 = 20.0;
/// The largest distance that the streaks' texture holds.
const FARTHEST: f32 = 60000.0;
const TAU: f32 = 6.283185307179586;

/// A step's settings, which the frame builder writes for each step.
struct Step {
    /// xy: the render size in pixels. zw: the size of the scene's textures in texels.
    render: vec4f,
    /// xy: the drawn size of the target that a reducing step reads, or of the tiles for the gather.
    /// zw: that texture's size in texels.
    source: vec4f,
    /// x: the rows of the step's own target. y: the texels on a side of a block that the step
    /// reduces. z: the pixels on a side of a tile. w: the gather's pairs of taps.
    counts: vec4f,
    /// x: the longest streak in pixels. y: 1 where the motion's texels average several samples.
    /// zw: unused.
    limits: vec4f,
    /// The inverse projection's terms that turn a depth value into a distance: the view-space z is
    /// (x * depth + y) / (z * depth + w).
    depth: vec4f,
    /// The matrix from this frame's clip space to the last frame's.
    reproject: mat4x4f,
    /// The values that follow the frame's time. x: the share of the frame's motion that the open
    /// shutter sees. y: the longest own motion that a streak follows, in image heights. zw: unused.
    shutter: vec4f,
}

@group(0) @binding(0) var<uniform> settings: Step;
/// The surfaces' own motion for the setup, the streaks for the reducing steps, or the scene's color
/// for the gather.
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var source_sampler: sampler;
/// The scene's depth for the setup, or the streaks for the gather.
#ifdef MULTISAMPLED
@group(0) @binding(3) var detail: texture_multisampled_2d<f32>;
#else
@group(0) @binding(3) var detail: texture_2d<f32>;
#endif
/// The longest streak around each tile, for the gather.
@group(0) @binding(4) var tiles: texture_2d<f32>;

@vertex
fn vs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
    return triangle(vertex);
}

/// The place on the image of a fragment of a target with `rows` rows, or the fragment at a place.
fn turned(place: vec2f, rows: f32) -> vec2f {
#ifdef WEBGL2
    return vec2f(place.x, rows - place.y);
#else
    return place;
#endif
}

/// The stored texel of pixel `pixel` of the image, in a texture with `rows` rows.
fn stored(pixel: vec2i, rows: f32) -> vec2i {
#ifdef WEBGL2
    return vec2i(pixel.x, i32(rows) - 1 - pixel.y);
#else
    return pixel;
#endif
}

/// The nearest depth value of the scene's texel: an edge pixel's color is mostly the object in
/// front, so it takes that object's streak.
fn depth_of(texel: vec2i) -> f32 {
#ifdef MULTISAMPLED
    var depth = 0.0;
    for (var sample_index = 0; sample_index < 4; sample_index++) {
        depth = max(depth, textureLoad(detail, texel, sample_index).x);
    }
    return depth;
#else
    return textureLoad(detail, texel, 0).x;
#endif
}

/// The distance along the view of a depth value.
fn distance_of(depth: f32) -> f32 {
    let d = settings.depth;
    return clamp(-(d.x * depth + d.y) / (d.z * depth + d.w), 0.0, FARTHEST);
}

/// True when `next` lies about as far from the camera as `here`, so one surface may hold both.
fn beside(here: f32, next: f32) -> bool {
    return abs(next - here) * DEPTH_STEPS < here;
}

@fragment
fn setup(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let render = settings.render.xy;
    let texel = vec2i(position.xy);
    let uv = turned(position.xy, settings.render.w) / render;
    let depth = depth_of(texel);
    let away = distance_of(depth);
    var own = textureLoad(source, texel, 0).xy;
    if settings.limits.y > 0.0 {
        // A pixel on the edge of a moving surface holds the average motion of its samples, which is
        // too short. It takes the longest of its neighbors on the same surface.
        let last = vec2i(settings.render.zw) - 1;
        for (var side = 0; side < 4; side++) {
            let sign_of_step = (side & 1) * 2 - 1;
            let step = select(vec2i(0, sign_of_step), vec2i(sign_of_step, 0), side < 2);
            let place = clamp(texel + step, vec2i(0), last);
            let motion = textureLoad(source, place, 0).xy;
            if dot(motion, motion) > dot(own, own)
                && beside(away, distance_of(textureLoad(detail, place, 0).x)) {
                own = motion;
            }
        }
    }
    // A surface that crosses too much of the image in one frame was put there and did not move, so it
    // has no streak of its own.
    if length(own * vec2f(render.x / render.y, 1.0)) > settings.shutter.y {
        own = vec2f(0.0);
    }
    var motion = own;
    let last_clip = settings.reproject * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, depth, 1.0);
    if last_clip.w > 1e-6 {
        let then = last_clip.xy / last_clip.w;
        motion += uv - vec2f(then.x * 0.5 + 0.5, 0.5 - then.y * 0.5);
    }
    let streak = motion * render * settings.shutter.x;
    let size = length(streak);
    let longest_allowed = settings.limits.x;
    return vec4f(streak * min(1.0, longest_allowed / max(size, 1e-6)), away, 1.0);
}

/// The longer of two streaks.
fn longer(a: vec2f, b: vec2f) -> vec2f {
    return select(a, b, dot(b, b) > dot(a, a));
}

@fragment
fn longest(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let side = i32(settings.counts.y);
    let first = vec2i(turned(position.xy, settings.counts.x)) * side;
    let end = min(first + side, vec2i(settings.source.xy));
    var kept = vec2f(0.0);
    for (var y = first.y; y < end.y; y++) {
        for (var x = first.x; x < end.x; x++) {
            kept = longer(kept, textureLoad(source, stored(vec2i(x, y), settings.source.w), 0).xy);
        }
    }
    return vec4f(kept, 0.0, 1.0);
}

@fragment
fn spread(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let tile = vec2i(turned(position.xy, settings.counts.x));
    let first = max(tile - 1, vec2i(0));
    let end = min(tile + 2, vec2i(settings.source.xy));
    var kept = vec2f(0.0);
    for (var y = first.y; y < end.y; y++) {
        for (var x = first.x; x < end.x; x++) {
            kept = longer(kept, textureLoad(source, stored(vec2i(x, y), settings.source.w), 0).xy);
        }
    }
    return vec4f(kept, 0.0, 1.0);
}

/// What the gather knows of the pixel it blurs along one direction.
struct Center {
    /// The distance from the camera.
    away: f32,
    /// How far its streak reaches each way along the direction, in pixels.
    reach: f32,
}

/// A tap: its color, its distance, its streak's reach along the direction and its weight.
struct Tap {
    color: vec4f,
    away: f32,
    reach: f32,
    weight: f32,
}

/// How much a streak that reaches `reach` pixels each way covers a place `apart` pixels away. A
/// streak shorter than a pixel fades out, and a still surface covers nothing.
fn covers(reach: f32, apart: f32) -> f32 {
    return saturate(reach - apart + 1.0) * saturate(reach);
}

/// The tap at place `at` on the image, `apart` pixels from `center` along `direction`.
fn tap(at: vec2f, apart: f32, direction: vec2f, center: Center) -> Tap {
    let render = settings.render;
    let place = clamp(at, vec2f(0.5), render.xy - 0.5);
    let streak = textureLoad(detail, stored(vec2i(place), render.w), 0).xyz;
    let color = textureSampleLevel(source, source_sampler, turned(place, render.w) / render.zw, 0.0);
    let reach = 0.5 * abs(dot(streak.xy, direction));
    // The share of the tap that lies in front of the pixel. Two surfaces at one distance share it.
    let nearer = max(min(center.away, streak.z), 1e-4);
    let front = saturate(0.5 + (center.away - streak.z) * DEPTH_STEPS / nearer);
    let weight = front * covers(reach, apart) + (1.0 - front) * covers(center.reach, apart);
    return Tap(vec4f(limit_hdr(color.rgb), color.a), streak.z, reach, weight);
}

@fragment
fn gather(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let texel = vec2i(position.xy);
    let at = turned(position.xy, settings.render.w);
    let color = textureLoad(source, texel, 0);
    // Jimenez's interleaved gradient noise moves the taps of each pixel by a different share of
    // their spacing, and its look into the tiles, so neither the taps nor the tiles show.
    let noise = fract(52.9829189 * fract(dot(floor(at), vec2f(0.06711056, 0.00583715))));
    let turn = 0.25 * vec2f(cos(noise * TAU), sin(noise * TAU));
    let tile = clamp(
        vec2i(floor(at / settings.counts.z + turn)),
        vec2i(0),
        vec2i(settings.source.xy) - 1,
    );
    let fastest = textureLoad(tiles, stored(tile, settings.source.w), 0).xy;
    if dot(fastest, fastest) < LEAST * LEAST {
        return color;
    }
    let own = textureLoad(detail, texel, 0).xyz;
    // Every second pair follows the pixel's own streak, which keeps the blur of a turning surface
    // round where its neighbors move another way.
    let second = select(fastest, own.xy, dot(own.xy, own.xy) >= LEAST * LEAST);
    let pairs = i32(settings.counts.w);
    var sum = vec4f(0.0);
    var weights = 0.0;
    for (var pair = 0; pair < pairs; pair++) {
        let streak = select(fastest, second, (pair & 1) == 1);
        let size = length(streak);
        let direction = streak / size;
        let apart = 0.5 * size * (f32(pair) + noise) / f32(pairs);
        let center = Center(own.z, 0.5 * abs(dot(own.xy, direction)));
        var ahead = tap(at + direction * apart, apart, direction, center);
        var behind = tap(at - direction * apart, apart, direction, center);
        // Where a moving surface in front covers one side of the pixel only, the other side shows
        // what lies behind it, so both sides then count alike.
        if ahead.away > behind.away && behind.reach > ahead.reach {
            ahead.weight = behind.weight;
        } else if behind.away > ahead.away && ahead.reach > behind.reach {
            behind.weight = ahead.weight;
        }
        sum += ahead.color * ahead.weight + behind.color * behind.weight;
        weights += ahead.weight + behind.weight;
    }
    let share = 0.5 / f32(max(pairs, 1));
    return sum * share + color * (1.0 - weights * share);
}
