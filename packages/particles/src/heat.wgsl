// Air that wobbles over hot ground, roofs and fire. The scene places boxes of hot air. Each pixel
// follows its line of sight from the eye to the thing that it shows, and adds up the hot air on the
// way. The more of it lies there, the further the picture bends. Air is hottest at the floor of its
// box and cools to nothing at the top.
#import null3d::bend::{bend_waves}

// Two scalars fill slots that a vector leaves free, so the block holds all that an effect may.
struct Uniforms {
    // The middle of each box from the eye, in meters, and how strongly its air bends the picture.
    air_a: vec4f,
    air_b: vec4f,
    air_c: vec4f,
    // Half of each box's size.
    half_a: vec3f,
    // The distance from the eye under which no air bends the picture, in meters.
    start: f32,
    half_b: vec3f,
    // How often the ripples repeat over the view, for each meter from the eye to the box.
    ripples: f32,
    half_c: vec3f,
    // The camera's turn, as a quaternion.
    turn: vec4f,
    // The tangent of half the camera's field of view, and the lens shift as twice its fractions of
    // the view's width and height.
    lens: vec3f,
}

/// The largest angle by which air of strength 1 bends a line of sight, in radians.
const BEND: f32 = 0.0012;
/// How fast the ripples rise, in their own lengths, and how much faster than water they change.
const RISE: f32 = 0.35;
const PACE: f32 = 2.6;
/// The half width past which a wider box bends no less for each meter of its air, in meters.
const WIDEST: f32 = 100.0;
/// How steeply up or down a line of sight runs, from 0 to 1, where the ripples leave the ring of
/// directions round the eye and lie flat over or under it.
const STEEP: vec2f = vec2f(0.6, 0.8);
/// The finest ripples, whose powers of two keep them whole over a full turn of the view.
const FINEST: f32 = 5.0;
/// The share of the picture's width and height over which the bend fades to nothing at its edge.
const EDGE: f32 = 0.04;
/// The distance that stands for the sky, in meters.
const SKY: f32 = 1e5;

/// The direction in the world of the line of sight through a place uv, and its share along the view.
fn sight(uv: vec2f, aspect: f32) -> vec4f {
    let across = (uv.x * 2.0 - 1.0 + uniforms.lens.y) * uniforms.lens.x * aspect;
    let upward = (1.0 - uv.y * 2.0 + uniforms.lens.z) * uniforms.lens.x;
    let ahead = normalize(vec3f(across, upward, -1.0));
    let axis = uniforms.turn.xyz;
    let aside = 2.0 * cross(axis, ahead);
    return vec4f(ahead + uniforms.turn.w * aside + cross(axis, aside), -ahead.z);
}

/// The part of a line of sight that lies in a box: where it enters and leaves, in meters from the
/// eye. It leaves before it enters where the line misses the box.
fn inside(ray: vec3f, middle: vec3f, half: vec3f, reach: f32) -> vec2f {
    // A part of the ray near 0 would divide by 0.
    let along = select(ray, vec3f(1e-6), abs(ray) < vec3f(1e-6));
    let one = (middle - half) / along;
    let two = (middle + half) / along;
    let near = min(one, two);
    let far = max(one, two);
    return vec2f(
        max(max(near.x, near.y), max(near.z, uniforms.start)),
        min(min(far.x, far.y), min(far.z, reach)),
    );
}

/// The ripples at a place in radians, of a size from 0 for the coarsest, blended from the two powers
/// of two that the size lies between.
fn ripples(place: vec2f, lift: vec2f, size: f32, time: f32) -> vec2f {
    let coarse = exp2(floor(size));
    return mix(
        bend_waves(place * coarse - lift, time * PACE),
        bend_waves(place * coarse * 2.0 - lift, time * PACE),
        fract(size),
    );
}

/// How the air of one box bends the line of sight: an angle in radians across and up, and how strong
/// the air on the line is, which the waves do not change.
fn bent(ray: vec3f, way: vec2f, air: vec4f, half: vec3f, time: f32) -> vec3f {
    let length = way.y - way.x;
    if air.w <= 0.0 || length <= 0.0 {
        return vec3f(0.0);
    }
    // The heat falls evenly with height, so the air halfway along the line stands for all of it.
    let height = ray.y * 0.5 * (way.x + way.y) - (air.y - half.y);
    let warmth = clamp(1.0 - height / (2.0 * half.y), 0.0, 1.0);
    // A line that crosses the whole box meets most of the bend that the air can give.
    let amount = 1.0 - exp(-2.0 * warmth * length / min(min(half.x, half.z), WIDEST));
    // The ripples keep about one size in meters, down to the finest that a picture shows.
    let size = clamp(log2(max(dot(air.xyz, air.xyz), 1.0)) * 0.5 + uniforms.ripples, 0.0, FINEST);
    // They belong to directions in the world, so they stay in place as the camera turns. Round the
    // eye a direction is its turn and its rise, and the ripples climb. Those angles crowd together
    // straight up and down, so there a direction is its place on the ground plane instead.
    let steep = smoothstep(STEEP.x, STEEP.y, abs(ray.y));
    var waves = vec2f(0.0);
    if steep < 1.0 {
        let about = vec2f(atan2(ray.x, ray.z), atan2(ray.y, sqrt(ray.x * ray.x + ray.z * ray.z)));
        waves = ripples(about, vec2f(0.0, RISE * time), size, time) * (1.0 - steep);
    }
    if steep > 0.0 {
        waves += ripples(ray.xz, vec2f(0.0), size, time) * steep;
    }
    let strength = air.w * amount;
    return vec3f(waves * (BEND * strength), strength);
}

/// The distance along the view of the nearest thing at the corners of a square around a place uv,
/// `spread` pixels from its middle to each side.
fn nearest(uv: vec2f, spread: vec2f) -> f32 {
    let across = vec2f(spread.x, -spread.y);
    return min(
        min(effectDistance(uv - spread), effectDistance(uv + spread)),
        min(effectDistance(uv - across), effectDistance(uv + across)),
    );
}

fn effect(input: EffectInput) -> vec4f {
    let aspect = input.size.x / input.size.y;
    let line = sight(input.uv, aspect);
    let ray = line.xyz;
    let reach = min(effectDistance(input.uv), SKY) / line.w;
    let way_a = inside(ray, uniforms.air_a.xyz, uniforms.half_a, reach);
    let way_b = inside(ray, uniforms.air_b.xyz, uniforms.half_b, reach);
    let way_c = inside(ray, uniforms.air_c.xyz, uniforms.half_c, reach);
    let bent_a = bent(ray, way_a, uniforms.air_a, uniforms.half_a, input.time);
    let bent_b = bent(ray, way_b, uniforms.air_b, uniforms.half_b, input.time);
    let bent_c = bent(ray, way_c, uniforms.air_c, uniforms.half_c, input.time);
    let most = max(bent_a.z, max(bent_b.z, bent_c.z));
    if most <= 0.0 {
        return input.color;
    }
    let angle = bent_a.xy + bent_b.xy + bent_c.xy;
    // Where the line meets the air that bends it most. Weak air round the eye then leaves a thing
    // before a fire guarded.
    // Of equal airs, the farther one counts, which guards more.
    var entry = 0.0;
    if bent_a.z == most { entry = max(entry, way_a.x); }
    if bent_b.z == most { entry = max(entry, way_b.x); }
    if bent_c.z == most { entry = max(entry, way_c.x); }
    entry *= line.w;
    // A thing that stands before the hot air keeps its place and its smooth edge. So a pixel beside
    // it keeps its own color.
    let texel = 1.0 / input.size;
    if nearest(input.uv, texel) < entry {
        return input.color;
    }
    let margin = min(input.uv, 1.0 - input.uv);
    let room = smoothstep(0.0, EDGE, min(margin.x, margin.y));
    let uv = input.uv + angle * (0.5 * room / uniforms.lens.x) * vec2f(1.0 / aspect, 1.0);
    // Nor may it show beside itself. The bent place blends four pixels, and an anti-aliased edge puts
    // a thing's color into the pixel next to its depth, so the check reads one pixel further out.
    if min(nearest(uv, 0.5 * texel), nearest(uv, 1.5 * texel)) < entry {
        return input.color;
    }
    return effectColor(uv);
}
