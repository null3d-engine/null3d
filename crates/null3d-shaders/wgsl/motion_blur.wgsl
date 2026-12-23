// Motion blur's steps: one triangle each over its target's drawn corner. Each pixel gathers the
// scene's color along the streaks that cross it, from the camera's motion and the surfaces' own. It
// is the reconstruction filter of McGuire, Hennessy, Bukowski and Osman (2012), with the pairs of
// mirrored taps of Jimenez (2014) and the second direction of Guertin, McGuire and Nowrouzezahrai
// (2014).
//
// - `setup` writes each pixel's streak at the render size: how far its surface moves across the
//   image while the shutter is open, in pixels, with its distance from the camera.
// - `longest` keeps two streaks of each block of texels: the longest, and the one that reaches
//   farthest across it. It runs twice, and leaves two streaks for each tile of the image.
// - `spread` joins the streaks of each tile with those of its eight neighbors, so a tile knows of
//   the surfaces whose streaks can reach it.
// - `gather` takes pairs of taps along two directions: the tile's longest streak, and the pixel's own
//   or the one that crosses. A tap in front of the pixel covers it as far as the tap's streak
//   reaches, and a tap behind it shows as far as the pixel's own streak reaches. So a moving surface
//   spreads over what lies behind it, and a still surface in front keeps its edge. Each tap counts
//   for the share of the open shutter in which its surface stands at the pixel, and only along the
//   direction that the surface moves in.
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
/// The most that one tap stands for, in taps. A short streak among long ones meets few taps, and
/// past this the few would show as grain.
const MOST_TAPS: f32 = 3.0;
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
    /// z: 1 where the step reduces blocks that hold two streaks. w: unused.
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

/// The depth values of the scene's texel. x: the nearest. y: the farthest. An edge pixel's color is
/// mostly the object in front, so it takes that object's streak.
fn depths_of(texel: vec2i) -> vec2f {
#ifdef MULTISAMPLED
    var depths = vec2f(0.0, 1.0);
    for (var sample_index = 0; sample_index < 4; sample_index++) {
        let depth = textureLoad(detail, texel, sample_index).x;
        depths = vec2f(max(depths.x, depth), min(depths.y, depth));
    }
    return depths;
#else
    return textureLoad(detail, texel, 0).xx;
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

/// True for a motion that crosses too much of the image in one frame. Such a surface was put there
/// and did not move.
fn jumps(motion: vec2f) -> bool {
    let render = settings.render;
    return length(motion * vec2f(render.x / render.y, 1.0)) > settings.shutter.y;
}

@fragment
fn setup(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let render = settings.render.xy;
    let texel = vec2i(position.xy);
    let uv = turned(position.xy, settings.render.w) / render;
    let depths = depths_of(texel);
    let depth = depths.x;
    let away = distance_of(depth);
    var own = textureLoad(source, texel, 0).xy;
    var mixed = settings.limits.y > 0.0 && dot(own, own) > 0.0;
#ifdef MULTISAMPLED
    mixed = mixed && !beside(away, distance_of(depths.y));
#endif
    var jumped = jumps(own);
    if mixed {
        // A pixel on the edge of a moving surface holds the average motion of its samples, which is
        // too short. It takes the longest of its neighbors that hold the same surface, and it has
        // jumped where one of them has.
        let last = vec2i(settings.render.zw) - 1;
        for (var near = 0; near < 9; near++) {
            let place = clamp(texel + vec2i(near % 3, near / 3) - 1, vec2i(0), last);
            let motion = textureLoad(source, place, 0).xy;
            jumped = jumped || jumps(motion);
            if dot(motion, motion) > dot(own, own)
                && beside(away, distance_of(depths_of(place).x)) {
                own = motion;
            }
        }
    }
    // A surface that jumped has no streak of its own.
    var motion = select(own, vec2f(0.0), jumped);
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

/// How far a streak reaches across the direction of another, in pixels times the other's length.
fn across(streak: vec2f, other: vec2f) -> f32 {
    return abs(streak.x * other.y - streak.y * other.x);
}

/// The two streaks of a tile once it takes in one more. xy: the longest. zw: the one that reaches
/// farthest across it, so a tile where two things cross knows both.
fn joined(kept: vec4f, streak: vec2f) -> vec4f {
    let grows = dot(streak, streak) > dot(kept.xy, kept.xy);
    let first = select(kept.xy, streak, grows);
    let next = select(streak, kept.xy, grows);
    return vec4f(first, select(kept.zw, next, across(next, first) > across(kept.zw, first)));
}

@fragment
fn longest(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let side = i32(settings.counts.y);
    let first = vec2i(turned(position.xy, settings.counts.x)) * side;
    let end = min(first + side, vec2i(settings.source.xy));
    // The setup's texels hold a distance where a block's hold a second streak.
    let blocks = settings.limits.z > 0.0;
    var kept = vec4f(0.0);
    for (var y = first.y; y < end.y; y++) {
        for (var x = first.x; x < end.x; x++) {
            let texel = textureLoad(source, stored(vec2i(x, y), settings.source.w), 0);
            kept = joined(kept, texel.xy);
            if blocks {
                kept = joined(kept, texel.zw);
            }
        }
    }
    return kept;
}

@fragment
fn spread(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let tile = vec2i(turned(position.xy, settings.counts.x));
    let first = max(tile - 1, vec2i(0));
    let end = min(tile + 2, vec2i(settings.source.xy));
    var kept = vec4f(0.0);
    for (var y = first.y; y < end.y; y++) {
        for (var x = first.x; x < end.x; x++) {
            let near = textureLoad(source, stored(vec2i(x, y), settings.source.w), 0);
            kept = joined(joined(kept, near.xy), near.zw);
        }
    }
    return kept;
}

/// True for a streak that is long enough to blur.
fn blurs(streak: vec2f) -> bool {
    return dot(streak, streak) >= LEAST * LEAST;
}

/// How well a streak follows a direction: 1 within about 10 degrees of it, and 0 from 20 on.
fn follows(streak: vec2f, direction: vec2f) -> f32 {
    let along = dot(streak, direction);
    return saturate(12.0 * along * along / max(dot(streak, streak), 1e-4) - 10.6);
}

/// The part of a streak that the taps along one of two directions stand for, so a streak that
/// follows both counts once.
fn part(streak: vec2f, direction: vec2f, other: vec2f) -> f32 {
    let here = follows(streak, direction);
    return here / max(here + follows(streak, other), 1.0);
}

/// How much a tap `apart` pixels away counts for a surface whose streak is `size` pixels long, on a
/// line of taps that reaches `span` pixels each way. A streak shorter than a pixel fades out, and a
/// still surface covers nothing. A streak shorter than the line meets fewer of its taps, so each
/// counts for more.
fn covers(size: f32, apart: f32, span: f32) -> f32 {
    let reach = 0.5 * size;
    return saturate(reach - apart + 1.0) * saturate(size) * min(span / max(reach, 0.5), MOST_TAPS);
}

/// The weights of a tap whose streak and distance `there` holds, `apart` pixels from a pixel with
/// those of `own`, on a line of taps along `direction` that reaches `span` pixels each way. `other`
/// is the direction of the pixel's other line. x: its weight in front of the pixel's surface. y: its
/// weight among that surface and those behind it.
fn weights_of(
    there: vec3f,
    own: vec3f,
    apart: f32,
    span: f32,
    direction: vec2f,
    other: vec2f,
) -> vec2f {
    // How far the tap lies in front of the pixel, from -1 behind it to 1 in front.
    let nearer = max(min(own.z, there.z), 1e-4);
    let order = clamp((own.z - there.z) * DEPTH_STEPS / nearer, -1.0, 1.0);
    let covering = covers(length(there.xy), apart, span) * part(there.xy, direction, other);
    let shown = covers(length(own.xy), apart, span) * part(own.xy, direction, other);
    // Two surfaces at one distance uncover each other, so the one that moves more decides.
    let level = max(covering, shown) * (1.0 - abs(order));
    return vec2f(covering * saturate(order), level + shown * saturate(-order));
}

@fragment
fn gather(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let render = settings.render;
    let texel = vec2i(position.xy);
    let at = turned(position.xy, render.w);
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
    let around = textureLoad(tiles, stored(tile, settings.source.w), 0);
    let fastest = around.xy;
    if !blurs(fastest) {
        return color;
    }
    let own = textureLoad(detail, texel, 0).xyz;
    // Every second pair follows the pixel's own streak, which keeps the blur of a turning surface
    // round where its neighbors move another way. A pixel that is still, or that moves as the
    // fastest does, looks along the streak that crosses it instead.
    let first = normalize(fastest);
    var second = own.xy;
    if !blurs(second) || follows(second, first) > 0.5 {
        second = select(fastest, around.zw, follows(around.zw, first) < 0.5 && blurs(around.zw));
    } else if follows(around.zw, normalize(second)) > 0.5 {
        // A faster surface that moves the same way reaches the pixel from farther off.
        second = longer(second, around.zw);
    }
    let lines = array<vec2f, 2>(first, normalize(second));
    let spans = 0.5 * vec2f(length(fastest), length(second));
    let pairs = i32(settings.counts.w);
    // Colors times their weights, with the weights in the last channel.
    var front = vec4f(0.0);
    var rest = vec4f(0.0);
    for (var line = 0; line < 2; line++) {
        let direction = select(lines[0], lines[1], line == 1);
        let other = select(lines[1], lines[0], line == 1);
        let span = select(spans.x, spans.y, line == 1);
        let count = (pairs + 1 - line) / 2;
        // Where both lines are one, the second one's taps fall between the first one's.
        let offset = fract(noise + 0.5 * f32(line));
        let share = 0.5 / f32(max(count, 1));
        for (var step = 0; step < 2 * count; step++) {
            let apart = span * (f32(step / 2) + offset) / f32(count);
            let side = f32((step & 1) * 2 - 1);
            let place = clamp(at + direction * apart * side, vec2f(0.5), render.xy - 0.5);
            let there = textureLoad(detail, stored(vec2i(place), render.w), 0).xyz;
            let light = limit_hdr(
                textureSampleLevel(source, source_sampler, turned(place, render.w) / render.zw, 0.0)
                    .rgb,
            );
            let weights = share * weights_of(there, own, apart, span, direction, other);
            front += vec4f(light, 1.0) * weights.x;
            rest += vec4f(light, 1.0) * weights.y;
        }
    }
    // What stands in front takes its share first, and the surfaces behind share what is left. The
    // pixel's own color fills the rest.
    let covered = min(front.a, 1.0);
    let shown = min(rest.a, 1.0 - covered);
    let light = front.rgb * (covered / max(front.a, 1e-4)) + rest.rgb * (shown / max(rest.a, 1e-4));
    return vec4f(light + color.rgb * (1.0 - covered - shown), color.a);
}
