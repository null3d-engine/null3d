// The open sea of cloud, kept from frame to frame. A march through the cloud reads its maps a few
// hundred times, and most of the picture's cloud barely changes from one frame to the next. So a
// compute pass marches one pixel in sixteen in each frame and carries the others along with the
// camera and the clouds' drift. Each pixel holds how near its cloud stands, so near tops and far
// towers each move as they should.
//
// The pass follows the sea alone. It knows nothing of the scene, so it marches behind the cliff too,
// and the sea that comes out from behind the cliff is there already. Where rock ends a ray in the
// cloud, the material marches as before (clouds.ts).
//
// Fewer frames share a round the faster the picture changes. The first frame and a frame after a cut
// march every pixel, so no old picture stays. So does a pixel that the last frame did not see.
//
// A pixel that moves between two pixels of the last frame is read through a filter, and each reading
// softens an edge. The material makes the edges that it shows stronger again. That brings no lost
// detail back, so the picture is no nearer to a march of every pixel. The pass never reads the
// stronger edges, so none grows harder from frame to frame.
//
// Hold mode and a replay draw only some of the frames that the scene steps through, and may draw one
// of them twice. So the pass marches every pixel in each frame there and keeps nothing.
//
// The engine keeps a history of the sky's own clouds, but it cannot keep this sea. It moves each cloud
// as one that stands at the height of its layer, and the tops of this sea stand from a few meters to
// more than a kilometer from the camera.
import {
	defineFeature,
	type QualityPreset,
	type SketchContext,
	type Texture,
} from '@null3d/engine';

/**
 * The frames that march every pixel of the open sea once, at most: a power of two up to 16. 1 keeps
 * nothing, so the material marches every pixel in every frame. The kept sea takes 16 bytes for each
 * pixel, so only High has it: weaker devices have the least memory to spare, and Ultra spends the time.
 */
export const TURNS: Record<QualityPreset, number> = { low: 1, medium: 1, high: 16, ultra: 1 };
/**
 * The fewest frames in a round, for a camera or a light that moves fast, and on a display so slow that
 * a round of four would last too long.
 */
const FEWEST = { moving: 4, slow: 2 } as const;
/**
 * What may change in one round: the camera's way over the clouds, as a share of its height over them;
 * the seconds, since the billows swell and sink; and the way that the light turns, in radians.
 */
const ROUND = { travel: 0.08, seconds: 0.5, light: 0.02 } as const;
/**
 * The largest change in one frame, as a share of a round's, that is still the same picture. Past it
 * the camera cut or the page set another time, and nothing is kept.
 */
const CUT = 0.6;
/**
 * How much the material sharpens the kept sea, for each doubling of the frames in a round. A CPU run
 * of this pass along the scene's route picked it: the sharpest edges in motion are then as strong as
 * those of a march of every pixel.
 */
const KEEN = 0.075;
/** The share of a pixel that the picture moves in a frame from which the filter softens it whole. */
const SOFT_FROM = 0.5;
/** The tangent of half the camera's upright field of view, which stays the same in this scene. */
const HALF_VIEW = Math.tan(Math.PI / 8);
/** The least height over the clouds that the camera's way is measured by, in meters. */
const LEAST_HEIGHT = 3;

/** What changed since the frame before. */
export interface Change {
	/** How far the camera moved over the clouds as they drift, in meters. */
	travel: number;
	/** How high the camera stands over the highest tops, in meters. */
	height: number;
	/** The clouds' own time, in seconds. It is below 0 when a page sets an earlier time. */
	seconds: number;
	/** How far the main light turned, in radians, or how much of it came or went. */
	light: number;
}

/**
 * The frames of the round that a frame belongs to, at most `most`, or 1 where the picture changed too
 * much to keep anything of it.
 */
export function turnsOf(most: number, change: Change): number {
	const share = Math.max(
		change.travel / Math.max(change.height, LEAST_HEIGHT) / ROUND.travel,
		change.seconds / ROUND.seconds,
		change.light / ROUND.light,
	);
	if (!(share <= CUT) || change.seconds < 0) return 1;
	let turns = most;
	while (turns > FEWEST.moving && turns * share > 1) turns /= 2;
	while (turns > FEWEST.slow && turns * change.seconds > ROUND.seconds) turns /= 2;
	return turns;
}

/**
 * How much the material sharpens a sea that `turns` frames share, from 0, where the picture moves
 * `pixels` pixels in a frame. A picture that stands still is read pixel for pixel, so nothing softens it.
 */
export const keenOf = (turns: number, pixels: number): number =>
	KEEN * Math.log2(turns) * Math.min(1, pixels / SOFT_FROM);

const seaWgsl = /* wgsl */ `
#import null3d::noise::{pcg3d, pixel_hash}

struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    /// The camera's turn, and its turn in the last frame, as quaternions.
    turn: vec4f,
    turnThen: vec4f,
    /// The camera's place, then the clouds' clock.
    eye: vec4f,
    /// The camera's way since the last frame over the clouds as they drift, then the frame's number.
    way: vec4f,
    /// The direction toward the main light, then how much of it there is.
    toward: vec4f,
    /// The march's steps, the billow map's texels, and the frames of a round.
    march: vec4f,
    /// The place of each fall's foot, west then east.
    falls: vec4f,
    /// The maps' layers, from the end: the billows' in w, the walls' in z.
    layers: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
/// What a pixel holds, as \`packed\` writes it: how much of the air's tone the cloud sends back, how
/// much of the main light's color, both as they add to the picture, then the cloud's opacity, and one
/// over its distance. The last is 0 only where no run has written.
@group(0) @binding(1) var output: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var history: texture_2d_array<f32>;
@group(1) @binding(0) var billows: texture_2d_array<f32>;
@group(1) @binding(1) var walls: texture_2d_array<f32>;
@group(1) @binding(8) var billows_sampler: sampler;
@group(1) @binding(9) var walls_sampler: sampler;

/// The values that the material takes as uniforms.
struct Sea {
    tone: vec3f,
    top: f32,
    toward: vec3f,
    depth: f32,
    warm: vec3f,
    heap: f32,
    rest: vec3f,
    tower: f32,
    drift: vec2f,
    steps: f32,
    reach: f32,
    texels: f32,
    lit: f32,
    fine: f32,
    falls: vec4f,
}

var<private> material: Sea;

fn sea_values() -> Sea {
    var sea: Sea;
    // The air's tone counts in the first number and the main light's color in the second.
    sea.tone = vec3f(1.0, 0.0, 0.0);
    sea.warm = vec3f(0.0, 1.0, 0.0);
    sea.rest = vec3f(0.0);
    sea.top = -10.5;
    sea.depth = 12.0;
    sea.heap = 9.0;
    sea.tower = 52.0;
    sea.reach = 1500.0;
    sea.drift = vec2f(0.45, 0.2);
    sea.falls = block.falls;
    sea.toward = block.toward.xyz;
    sea.lit = block.toward.w;
    sea.steps = block.march.x;
    sea.texels = block.march.y;
    sea.fine = 1.0;
    return sea;
}

fn billow(uv: vec2f, lod: f32) -> vec4f {
    return textureSampleLevel(billows, billows_sampler, uv, i32(block.layers.w), lod);
}

fn rim(turn: f32) -> vec4f {
    return textureSampleLevel(walls, walls_sampler, vec2f(turn, 0.5), i32(block.layers.z), 0.0);
}

fn cloud_clock() -> f32 {
    return block.eye.w;
}

// march {
// light {
/// The hue of the set sun's last light on the cloud, at a luminance of one: rose gold.
const REST: vec3f = vec3f(1.75, 0.84, 0.39);

/// The cloud's tone of the air toward a direction. After sunset the sky over the sun's place still
/// glows, so the cloud on that side holds a warm rest while the other side turns violet.
fn tone_at(dir: vec3f) -> vec3f {
    let side = saturate(dot(dir.xz, material.rest.xy) * 0.5 + 0.5);
    let level = dot(material.tone, vec3f(0.2126, 0.7152, 0.0722));
    return mix(material.tone, level * REST, material.rest.z * side * side);
}

/// The cloud's color, from the grey of a billow's shaded hollow at form 0 to its sky-lit top at form
/// 1, with the main light's own color where it falls on the cloud, so the low sun warms the tops and
/// leaves the hollows lilac.
fn cloud_color(tone: vec3f, form: f32, lit: f32) -> vec3f {
    return tone * mix(0.55, 2.3, form * form) + material.warm * lit;
}

/// The air between the camera and a point: the cloud keeps its light and shade over the first few
/// hundred meters, then fades fast into the air's own color, so the horizon is one soft haze.
fn aerial(tone: vec3f, color: vec3f, distance: f32) -> vec3f {
    let far = distance / 1000.0;
    return mix(color, tone * 1.75, 0.8 * (1.0 - exp(-far * far)));
}
// } light

/// The billow map's tile, in meters: the module's TILE.
const TILE: f32 = 160.0;

/// How much of the near sea's own detail a point takes, by its distance from the cliff's middle: all
/// of it round the cliff, and less and less over a wide band, so the near sea turns into the far one
/// with no ring.
fn near_share(r: f32) -> f32 {
    return 1.0 - smoothstep(60.0, DETAIL, r);
}

/// Near the cliff the billows carry small domes of their own, a few meters across, which catch light
/// on their tops and shade between them.
fn small_domes(q: vec2f, lod: f32, share: f32) -> f32 {
    let small = billow((q + vec2f(91.0, 17.0)) / (TILE * 0.3), lod + 1.74).r;
    return 4.5 * (small - 0.6) * share;
}

/// The billows' edges fray, so a top never ends on one clean line.
fn frayed(q: vec2f, lod: f32, share: f32) -> f32 {
    return share * billow((q + vec2f(7.0, 19.0)) / 21.0, lod).b;
}
/// The radius of the disc round the cliff where the sea's tops stand; the towers rise past it.
const NEAR: f32 = 180.0;
/// Where the near sea's small domes and frayed edges have faded out.
const DETAIL: f32 = 260.0;
/// How much the cloud's own tone greys round each fall's foot, unevenly, as the concept's cloud lies
/// a little greyer and mottled under the falls. The spray keeps its own brightness.
const FOOT_SHADE: f32 = 0.1;
/// How much spray each fall's foot raises in the cloud, the west's then the east's. In the concept the
/// west fall drops into a bright mass of mist, and the east one into the even grey cloud: where a foot
/// raises no spray, the cloud round it lies calm instead, with no heap and no puff climbing the wall,
/// so the rock beside the fall stays dark down to the cloud's level.
const SPRAY: vec2f = vec2f(1.0, 0.9);
/// How far a ray runs on past a wall that lies deep in the cloud, in meters.
const THROUGH: f32 = 60.0;
/// How far under the highest tops a surface counts as the sea's hidden floor: a little over the floor
/// itself, so a rounded depth still does.
const FLOOR_UNDER: f32 = 4.8;
/// The radius inside which mist can drift at the walls' foot: past the widest rim and the mist's reach.
const MISTY: f32 = 46.0;

/// How much a pair of strengths, one for each fall's foot, holds a point, in xz: each foot's own,
/// fading from \`near\` to \`far\` meters from it.
fn near_falls(p: vec2f, strength: vec2f, near: f32, far: f32) -> f32 {
    let west = strength.x * (1.0 - smoothstep(near, far, length(p - material.falls.xy)));
    let east = strength.y * (1.0 - smoothstep(near, far, length(p - material.falls.zw)));
    return max(west, east);
}

/// The rim's radius, the heap's share, the mist's share and the front wall's share at a point's
/// bearing round the cliff.
fn wall_at(p: vec2f) -> vec4f {
    let turn = atan2(p.y, p.x) / 6.283185307 + 0.5;
    let w = rim(turn);
    return vec4f(18.0 + 20.0 * w.r, w.g, w.b, w.a);
}

/// How far a point stands from where mist or spray can hang, in meters: over their highest rise, or
/// outside both the ring along the walls and the discs round the falls' feet. Under 0 is within.
fn mist_gap(p: vec3f) -> f32 {
    let past = length(p.xz) - wall_at(p.xz).x;
    let ring = max(past - 11.0, CRAGS - 1.0 - past);
    let foot = min(length(p.xz - material.falls.xy), length(p.xz - material.falls.zw)) - 16.0;
    return max(p.y - (material.top + 9.0), min(ring, foot));
}

/// How high the mist's wisps climb over their foot, in meters: about a third of the cliff that shows.
const WISPS: f32 = 11.0;
/// The light of the sea's deepest hollow round the cliff, as a share of its brightest top.
const LEAST: f32 = 0.68;
/// How far the crags stand out past the rim's line, in meters.
const CRAGS: f32 = 3.0;
/// How dense the mist hangs at the cliff's foot where nothing tears it.
const MIST: f32 = 3.0;

/// How tall the mist stands at a place, from 0 where the air is clear near the sea to 1 in its tallest
/// wisps. \`p\` is the place in xz and \`rise\` its height over the mist's foot. The wisps drift with the
/// sea's air and lean as they climb, so none slides over the rock. The air that a fall drags down
/// blows them away beside it, so its rainbow stands on dark rock.
fn standing(p: vec2f, rise: f32) -> f32 {
    let held = p + material.drift * cloud_clock() + vec2f(rise * 0.9, rise * -0.5);
    return (1.0 - near_falls(p, vec2f(1.0), 7.0, 14.0)) * smoothstep(0.38, 0.58, billow(held / 88.0 + vec2f(0.075, 0.063), 0.0).b);
}

/// How far the sea lies lower at the west fall, in meters, so the dark wall shows beside the water.
const SUNK: f32 = 4.5;

/// How far the sea lies lower at a place, in meters: most at the west fall, and less with distance.
fn sunk_at(p: vec2f) -> f32 {
    return SUNK * (1.0 - smoothstep(10.0, 26.0, length(p - material.falls.xy)));
}

/// How much of a far tower stands at the last point that cloud_at read, from 0 to 1.
var<private> towering: f32;

/// The cloud at a point: its height there, in meters, from the sea's two layers of billows, the
/// heaps against the walls and the far towers; the mist at the walls' foot; the small billows' own
/// height, low in the clefts between domes; and a fray that eats into the billows' edges. The map's
/// mip level follows the ray's footprint, so no grain shimmers.
fn cloud_at(at: vec3f, lod: f32) -> vec4f {
    let sunk = sunk_at(at.xz);
    let p = at + vec3f(0.0, sunk, 0.0);
    let clock = cloud_clock();
    let q = p.xz + material.drift * clock;
    let a = billow(q / TILE, lod).r;
    // The larger copy turns and drifts its own way, and rises on a clock of its own, so the two
    // layers shear apart and their billows boil as they combine.
    let s = vec2f(q.x * 0.8 - q.y * 0.6, q.x * 0.6 + q.y * 0.8) * 0.92 + vec2f(37.0, 11.0) + vec2f(0.11, 0.07) * clock;
    let b = billow(s / (TILE * 2.6), max(lod - 1.4, 0.0)).g;
    // A much larger copy sets how high the billows stand: great heaps in places, a calmer sea
    // between them, so the sea is never one even pattern. It migrates slowly the other way, so the
    // sea of heaps itself changes over a timelapse.
    let big = billow((q * 0.97 + vec2f(13.0 - clock * 0.035, 71.0 + clock * 0.05)) / (TILE * 5.5), max(lod - 2.5, 0.0)).g;
    // The billows swell and sink in a slow cycle, each part at its own phase, so the sea grows and
    // fades as a timelapse shows.
    let swell = 0.86 + 0.24 * sin(clock * 0.4 + a * 6.2831853);
    let relief = material.depth * mix(0.5, 1.6, smoothstep(0.2, 0.8, big)) * swell;
    var h = material.top - relief + relief * clamp((0.8 * b + 0.3 * a) / 1.02, 0.0, 1.0);
    var mist = 0.0;
    var fray = 0.0;
    let r = length(p.xz);
    towering = 0.0;
    let closeness = near_share(r);
    if r < NEAR {
        let wall = wall_at(p.xz);
        // Against the walls, domes of their own heap up over the sea where the walls' map lets them.
        let close = 1.0 - smoothstep(0.0, 17.0, r - wall.x);
        let dome = billow((q + vec2f(53.0, 29.0)) / (TILE * 0.35), lod + 1.5).r;
        // Round a calmed fall's foot the cloud lies flat: no heap rises and no puff climbs the wall.
        let calm = near_falls(p.xz, 1.0 - SPRAY, 4.0, 14.0);
        // Low domes gather all round the foot, so no wall stands in open air.
        let heaped = material.top - 1.5 + (material.heap * wall.y + 3.5) * pow(dome, 0.8) * close * (1.0 - calm);
        // They keep the sea high round the cliff, and let it sink to its own height over a wide band,
        // so it never drops at the disc's edge like a shelf.
        h = max(h, mix(heaped, h, smoothstep(50.0, NEAR, r)));
        h += small_domes(q, lod, closeness);
        fray = frayed(q, lod, closeness);
        // Mist stands round the whole foot of the cliff and rises from the sea's level to an uneven
        // height, thinning as it climbs. It veils the rock over the billows, so the wall fades into
        // the cloud.
        // It hangs in front of the crags alone. Behind their line a ray into a gap between two pillars would
        // gather more than one that ends on a pillar, and each gap would show as a pale strip.
        let foot = smoothstep(CRAGS - 1.0, CRAGS + 1.5, r - wall.x) * (1.0 - smoothstep(CRAGS + 1.5, 11.0, r - wall.x));
        let rise = p.y - (material.top - 2.0);
        if foot * wall.z > 0.001 && p.y > h - 0.5 && rise < WISPS {
            // The wisps hang in the sea's own air and drift with it. Smaller tears run through them.
            let held = q + vec2f(rise * 0.9, rise * -0.5);
            let stand = standing(p.xz, rise);
            // Low before the front wall, whose dark columns run down to one soft, uneven line.
            let reach = mix(7.5, WISPS, stand) * mix(1.0, 0.6, wall.w);
            let band = smoothstep(-0.5, 0.8, p.y - h) * (1.0 - smoothstep(reach * 0.25, reach, rise)) * (1.0 - smoothstep(-3.0, 0.0, p.y));
            let torn = billow(vec2f(held.x + held.y * 0.35 + rise * 0.6, held.y - rise * 1.1 + cloud_clock() * 0.3) / 31.0, 0.0).b;
            let climbing = calm * smoothstep(material.top - 1.0, material.top + 2.0, p.y);
            mist = foot * wall.z * band * mix(0.55, 1.0, stand) * MIST * (0.35 + 0.65 * smoothstep(0.4, 0.6, torn)) * (1.0 - 0.6 * climbing);
        }
        // Spray where a fall drops into the cloud: a mass of round puffs round its foot, densest low
        // down, that climbs over the tops and takes in the stream's last third. It thins over the
        // last meters before the rock, so it meets the wall softly.
        let spraying = near_falls(p.xz, SPRAY, 4.0, 16.0);
        if spraying > 0.001 {
            let climb = p.y - (material.top - 2.0);
            let soft = mix(0.3, 1.0, smoothstep(0.5, 5.0, r - wall.x));
            let spray = spraying * soft * smoothstep(-0.5, 0.8, p.y - h) * (1.0 - smoothstep(3.0, 8.5, climb));
            let along = atan2(p.z, p.x) * wall.x;
            let puffs = billow(vec2f(along + 31.0, (p.y - cloud_clock() * 0.8) * 1.4) / 18.0, 0.0).r;
            mist = max(mist, spray * (0.8 + 1.6 * smoothstep(0.25, 0.7, puffs)));
        }
    } else {
        // Far out, the billows of the largest copy rise into towers past the horizon, and sink
        // back into the sea before the rays' reach, so no tower is cut where the rays end. Each
        // tower climbs and sinks on a slow cycle of its own, so the far rows grow and fade.
        let rise = smoothstep(NEAR, 330.0, r) * (1.0 - smoothstep(900.0, 1350.0, r)) * smoothstep(0.3, 1.0, big);
        let pulse = 0.55 + 0.45 * sin(clock * 0.22 + big * 6.2831853 + r * 0.02);
        h += material.tower * rise * rise * pulse;
        if closeness > 0.0 {
            h += small_domes(q, lod, closeness);
            fray = frayed(q, lod, closeness);
        }
        towering = rise;
    }
    return vec4f(h - sunk, mist, a, fray);
}

/// The sea's folds at a point round the cliff, as light and shade over and under 0: folds about a third
/// of the cliff's width, with smaller ones on them. The two copies turn apart, so no repeat shows.
fn folds(at: vec2f) -> f32 {
    let q = at + material.drift * cloud_clock();
    let one = vec2f(q.x * 0.87 - q.y * 0.5, q.x * 0.5 + q.y * 0.87) / (TILE * 0.8);
    let two = vec2f(q.x * 0.31 + q.y * 0.95, q.y * 0.31 - q.x * 0.95) / (TILE * 0.328);
    let large = smoothstep(0.2, 0.8, billow(one + vec2f(0.23, 0.61), 1.0).g);
    let fine = smoothstep(0.2, 0.8, billow(two + vec2f(0.67, 0.29), 1.0).r);
    return 0.75 * (large - 0.5) + 0.6 * (fine - 0.5) * mix(0.5, 1.2, large);
}

/// How high a top stands in the sea, from 0 in its deepest hollow to 1 over its highest billows.
fn lift_of(height: f32) -> f32 {
    let deepest = material.depth * 1.6;
    return clamp((height - material.top + deepest) / (deepest + 5.0), 0.0, 1.0);
}

/// The distance along the ray at which it leaves a disc round the cliff of radius r, in xz.
fn leave_disc(eye: vec2f, dir: vec2f, r: f32) -> f32 {
    let a = dot(dir, dir);
    if a < 1e-8 {
        return 1e9;
    }
    let b = dot(eye, dir);
    let c = dot(eye, eye) - r * r;
    return (-b + sqrt(max(b * b - a * c, 0.0))) / a;
}

/// How thick the cloud is at a point, as the billows' body and the mist apart: the body thickens
/// over its top meters, softer far off, and frays where its edge is eaten.
fn density_of(p: vec3f, here: vec4f, t: f32) -> vec2f {
    let soft = 2.2 + t * 0.05;
    let inside = here.x - p.y - here.w * 1.8;
    return vec2f(smoothstep(-0.3, soft, inside) * 1.4, here.y * 0.45);
}

/// How much of the cloud at a point is lost in haze: the far sea melts into the dome behind it, which
/// holds the low sun's glow, so no line shows at the horizon. The towers over the sea stay.
fn lost_at(p: vec3f, distance: f32) -> f32 {
    let far = smoothstep(0.25, 0.9, distance / material.reach);
    return far * (1.0 - smoothstep(0.0, 14.0, p.y - material.top));
}

/// The mist that takes the rock's place at a distance, in the middle tone of the sea round it.
fn rock_mist(tone: vec3f, distance: f32) -> vec3f {
    return aerial(tone, cloud_color(tone, 0.66, 0.15 * max(material.toward.y, 0.0)), distance);
}

/// How near the last march's cloud stands: the mean of one over the distance to it, by how much of the
/// ray each part of the cloud takes, times the march's opacity.
var<private> nearness: f32;

/// Follows a view ray from \`eye\` along \`dir\` into the cloud and sums what it passes: the color, then
/// the opacity. \`air\` is the cloud's tone toward the ray, and \`pixel\` the size of a pixel per meter of
/// distance, for the map's mip level. \`jitter\` moves the ray's first step by a share from 0 to 1, and
/// \`seed\` is the reference's own random number.
/// Where \`limitHit\` says that the ray meets rock, \`end\` is the distance to it, \`rock\` the same
/// distance smoothed over its edges, and \`fade\` how far the rock is lost in the cloud (\`rock_fade\`).
/// A ray over open sea takes the reach for both distances.
fn march(eye: vec3f, dir: vec3f, air: vec3f, pixel: f32, jitter: f32, seed: f32, limitHit: bool, end: f32, rock: f32, fade: vec3f) -> vec4f {
    nearness = 0.0;
    let fine = material.fine;
    let reference = fine > 1.0;
    // How far the ray ends in open cloud rather than on rock that shows.
    let over_sea = select(1.0, fade.x, limitHit);
    let through = fade.x > 0.0;
    let limit = select(end, rock + select(0.0, THROUGH, through), limitHit);
    // Where the ray can first meet cloud: under the heaps' highest tops inside the disc round the
    // cliff, and under the towers' highest tops past it.
    let low = material.top + material.heap + 1.0;
    let high = material.top + material.tower + 1.0;
    var start = 0.0;
    if eye.y > low {
        let down = select(1e9, (eye.y - low) / max(-dir.y, 1e-6), dir.y < 0.0);
        let leave = leave_disc(eye.xz, dir.xz, NEAR);
        if down <= leave {
            start = down;
        } else if eye.y + dir.y * leave <= high {
            start = leave;
        } else if dir.y < 0.0 {
            start = (eye.y - high) / -dir.y;
        } else {
            start = 1e9;
        }
    }
    if start >= limit {
        return vec4f(0.0);
    }
    let texel = TILE / material.texels;
    // The reference starts each frame's ray anywhere within its first short step.
    let offset = select(jitter * (0.35 + start * 0.008), seed * (0.3 + start * 0.07) / fine, reference);
    var t = min(start + offset, mix(start, limit, 0.5));
    var clear = 1.0;
    var color = vec3f(0.0);
    // How much of the rock shows through the cloud, once the ray has met it.
    var bare = 0.0;
    var met = false;
    // How much of the ray's cloud is lost in the haze of the far sea.
    var lost = 0.0;
    var form = 0.0;
    var sunlit = 0.0;
    var lit = false;
    // How many billows the ray has taken light from: past the first, a billow met after clear air
    // takes its own light, so a heap's outline in front of another is not cut hard.
    var lights = 0;
    // Where along the ray its light was last read, and the shade of the billows toward the sun.
    var litAt = 0.0;
    var shadow = 1.0;
    let steps = i32(material.steps * fine);
    // The light and shade of the sea's folds where the ray first meets cloud.
    var rolling = 0.0;
    var rolled = false;
    // The last point in clear air, where the search for the cloud's edge starts.
    var last = t;
    // A step through clear air reads the cloud's height alone, so it spends half of what a step
    // through cloud does, and a ray along the horizon reaches the far edge of the sea.
    var spent = 0;
    for (var i = 0; i < 2 * steps && spent < 2 * steps; i++) {
        spent += 2;
        if through && !met && t >= rock {
            met = true;
            color += clear * fade.y * rock_mist(air, end);
            bare = clear * (1.0 - fade.x - fade.y);
            clear *= fade.x;
        }
        if t >= limit || clear < 0.02 {
            break;
        }
        var p = eye + dir * t;
        // A ray that climbs past the highest towers meets no more cloud.
        if p.y > high && dir.y >= 0.0 {
            break;
        }
        let lod = log2(max(t * pixel / texel, 1.0));
        // Over its last meters before the scene's surface the cloud thins away, so a wall fades into the
        // cloud with no cut line along its blocks. A deep cleft counts as a shallow one, so no more cloud
        // gathers in it than before the crags beside it. Where the wall is lost in the cloud anyway, the
        // cloud before it stays whole.
        let contact = select(1.0, max(smoothstep(0.0, 5.0, rock - max(fade.z - 5.0, 0.0) - t), fade.x), limitHit);
        var here = cloud_at(p, lod);
        let near_tower = towering;
        // The billows thin over their last meters before the rock; the mist only over its last
        // meter, so it runs on up to the rock and veils it.
        // No mist fills the rock that the ray runs through.
        let touch = vec2f(contact, select(1.0, select(max(smoothstep(0.0, 1.0, rock - t), fade.x), 0.0, met), limitHit));
        var parts = density_of(p, here, t) * touch;
        if parts.x > 0.002 && !lit && t > last {
            // The step from clear air or mist went past the billow's edge: halve the gap eight
            // times to find it, so the edge neither rings nor grains with the steps. With fewer
            // halvings, neighbours land metres apart on the entry, and the far edge grains.
            var lo = last;
            var hi = t;
            for (var k = 0; k < 8; k++) {
                let mid = 0.5 * (lo + hi);
                let q = eye + dir * mid;
                let d = density_of(q, cloud_at(q, lod), mid).x;
                if d > 0.002 {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            t = hi;
            p = eye + dir * t;
            here = cloud_at(p, lod);
            parts = density_of(p, here, t) * touch;
        }
        let density = parts.x + parts.y;
        let h = here.x;
        let above = p.y - h;
        if density > 0.002 {
            let reach = length(p.xz);
            if !rolled && reach < DETAIL {
                rolled = true;
                rolling = folds(p.xz);
            }
            // A ray reads its light again every few meters on its way through the cloud, so a billow
            // that it reaches past another's edge takes its own light, and their outlines blend by
            // how much of each the ray crossed rather than switch on one line.
            if lit && lights < 8 && t - litAt > 1.0 + t * 0.02 {
                lit = false;
            }
            if !lit && parts.x > 0.002 {
                // Where the ray first meets the billow, past any mist: its slope, from its heights a step to each
                // side; the sky's light on the sides that face up; the main light on the sides that
                // face it, unless a billow toward it stands higher; the clefts between domes; and how
                // high this top stands in the sea.
                // The slope is read over a few meters, so the light follows the great billows'
                // form rather than every small dome on them.
                let e = 2.5 + t * 0.02;
                let hx = cloud_at(p + vec3f(e, 0.0, 0.0), lod + 1.0).x;
                let hz = cloud_at(p + vec3f(0.0, 0.0, e), lod + 1.0).x;
                let hc = cloud_at(p, lod + 1.0).x;
                let normal = normalize(vec3f(hc - hx, e, hc - hz));
                let sun = material.toward;
                let across = max(length(sun.xz), 0.05);
                // The billows toward the sun shade this one, read at the ray's first billow alone;
                // later readings keep it.
                for (var k = 1; k <= 3 && lights == 0; k++) {
                    let d = (4.0 + t * 0.02) * f32(k * k);
                    let toward = p.xz + sun.xz / across * d;
                    let rise = cloud_at(vec3f(toward.x, p.y, toward.y), lod + 1.0).x - (p.y + sun.y / across * d);
                    shadow = min(shadow, 1.0 - 0.75 * smoothstep(0.0, 3.0, rise));
                }
                // With no main light, as between sunset and the moon's light, no side is the bright one.
                let facing = clamp(dot(normal, sun) * 0.5 + 0.5, 0.0, 1.0) * shadow;
                let lambert = mix(0.5, facing, material.lit);
                // How far this top stands over or under the billows round it, from the map's
                // coarse level: a top over its neighbours takes the sky's full light, and a hollow
                // among them lies in their shade, whatever the sun's height.
                let around = cloud_at(p, max(lod + 2.0, log2(16.0 / texel))).x;
                // A heap against a wall stands far over the sea round it, so it takes its light from
                // its own round form: its top bright and its sides grey.
                let wall = wall_at(p.xz);
                let heapy = select(0.0, (1.0 - smoothstep(0.0, 17.0, reach - wall.x)) * wall.y, reach < NEAR);
                let open = clamp(0.5 + (here.x - around) / mix(2.0, 8.0, heapy), 0.0, 1.0);
                let cleft = smoothstep(0.12, 0.75, here.z);
                let lift = lift_of(here.x + sunk_at(p.xz));
                let up = max(normal.y, 0.0);
                let sea = 0.1 * up + 0.25 * lambert + 0.45 * open + 0.1 * cleft + 0.2 * lift;
                let round = 0.05 + 0.65 * up * up + 0.15 * lambert + 0.2 * open;
                // Close to the walls the cliff hides part of the sky, so the cloud there is greyer.
                let hidden = select(1.0, 0.9 + 0.1 * smoothstep(0.0, 30.0, reach - wall.x), reach < NEAR);
                // Large soft masses of the sea, some brighter and some greyer, as in the concept.
                let massAt = (p.xz + material.drift * cloud_clock()) * 0.97 + vec2f(71.0, 13.0);
                let mass = billow(massAt / (TILE * 3.0), 0.0).g;
                // Light scatters far inside a cloud, so even the deepest hollow near the cliff is a soft grey, and
                // its folds still show.
                let least = LEAST * near_share(reach);
                // Far off the ray meets the sea at a grazing angle, so a heap shows by how high its side
                // stands: grey low down between two heaps and bright toward its top.
                let distant = smoothstep(150.0, 420.0, reach);
                let raised = smoothstep(-0.55 * material.depth, 0.45 * material.tower, here.x - material.top);
                let heaped = 0.3 + 0.35 * raised + 0.6 * lift + 0.25 * (normal.y * lambert - 0.4);
                form = mix(least, 1.0, clamp((mix(mix(sea, round, heapy), heaped, 0.7 * distant) + (mass - 0.5) * (1.0 + 0.9 * distant) + near_share(reach) * rolling) * hidden, 0.0, 1.0));
                sunlit = max(dot(normal, sun), 0.0) * shadow * (0.5 + 0.5 * cleft) * hidden * hidden * hidden;
                lit = true;
                lights += 1;
                litAt = t;
            }
            // The last step before the rock ends at its surface, so the cloud before a wall thins smoothly.
            let stride = min((0.35 + t * 0.008) / fine, select(limit, max(rock, t + 0.01), through && !met) - t);
            // Deeper in the billow the cloud darkens a little.
            let deep = exp(-max(-above, 0.0) / 3.0);
            // Mist is a grey that the sun barely reaches; the billow takes its own light. Mist met
            // before the billow is all mist, and its steps move the billow's edge search on.
            let misty = select(1.0, clamp(parts.y / density, 0.0, 1.0), lit);
            if !lit {
                last = t;
            }
            // Round each fall's foot the cloud and its mist grey a little and unevenly. The spray
            // there catches the light and reads brighter than the cloud, unevenly too, and darker
            // toward the wall, whose rock shades it.
            var shaded = 1.0;
            let under = near_falls(p.xz, vec2f(1.0), 8.0, 30.0);
            if under > 0.001 {
                let mottle = billow((p.xz + vec2f(p.y * 0.7, 0.0)) / 7.0 + vec2f(0.31, 0.17), 0.0).b;
                shaded = 1.0 - FOOT_SHADE * under * (0.4 + 1.2 * mottle);
            }
            let glow = near_falls(p.xz, SPRAY, 6.0, 20.0);
            // How far the point stands out from the cliff's wall. Far off, no light reads it.
            var from_wall = NEAR;
            if reach < NEAR {
                from_wall = reach - wall_at(p.xz).x;
            }
            // Mist before the rock is a grey that veils it. Over open cloud the same grey would read as
            // a dark hole in the sea, so there the mist takes the light of the tops round it.
            var spraylit = mix(max(0.8 + 0.4 * rolling, 0.72), max(0.95 + 0.4 * rolling, 0.85), over_sea) * shaded;
            if glow > 0.001 {
                let grain = billow((p.xz + vec2f(p.y * 0.7, 0.0)) / 9.0, 0.0).b;
                let wallward = 1.0 - smoothstep(0.0, 8.0, from_wall);
                spraylit = mix(spraylit, 1.05 * mix(0.84, 1.08, grain) * (1.0 - 0.25 * wallward) * (0.95 + 0.6 * rolling), glow);
            }
            let greyed = form * shaded;
            // Spray is thin and white, so the main light reaches all of it. It reaches the mist over open
            // cloud by its height.
            let open_sun = 0.5 * over_sea * max(material.toward.y, 0.0) * material.lit;
            let spraysun = max(0.8 * glow, open_sun) * misty * spraylit;
            // Close to the wall the rock hides part of the sky, so the billows there are darker.
            let formed = max(mix(greyed, spraylit, misty) - 0.15 * (1.0 - smoothstep(2.0, 18.0, from_wall)) * (1.0 - glow), max(LEAST * near_share(reach), 0.05));
            let tone = cloud_color(air, formed, sunlit * (1.0 - misty) + spraysun) * mix(0.72, 1.0, deep);
            let alpha = 1.0 - exp(-density * stride);
            color += clear * alpha * aerial(air, tone, t);
            lost += clear * alpha * lost_at(p, t);
            nearness += clear * alpha / t;
            clear *= 1.0 - alpha;
            t += stride;
        } else {
            // Clear air: step a share of the height over the tops, never so far that a billow's
            // side slips between two steps, and in short steps through the mist by the walls.
            // A step from clear air reaches no deeper into that mist than a short step does, or a ray
            // that ends on the rock behind it would pass it by and leave the rock bare.
            // There the shortest step passes the longest, and the longest must win. clamp leaves
            // that case open, and some GPUs then take the shortest step and jump over the mist.
            // Far off a step is longer than a tower's top is wide, so near a tower the steps are short.
            let shortest = 0.3 + t * mix(0.07, 0.018, smoothstep(0.0, 0.12, near_tower));
            var longest = 4.0 + t * 0.09;
            if !met && length(p.xz) < MISTY + longest {
                longest = min(longest, 0.5 + t * 0.01 + max(mist_gap(p), 0.0));
            }
            last = t;
            spent -= 1;
            lit = lit && lights >= 3;
            t += min(max(above * 0.5, shortest / fine), longest / fine);
            if through && !met {
                t = min(t, max(rock, last + 0.01));
            }
        }
    }
    // A ray that runs out of steps over open sea would show the dome through a hole: it meets the
    // sea's tops where they lie on average, in the tone of the cloud's height there.
    if clear > 0.02 && t < limit && limit >= material.reach && dir.y < -0.002 {
        let meet = max((eye.y - (material.top - material.depth * 0.4)) / -dir.y, t);
        let there = cloud_at(eye + dir * meet, log2(max(meet * pixel / texel, 1.0))).x;
        let tone = cloud_color(air, mix(0.6, 1.0, lift_of(there)), 0.6 * max(material.toward.y, 0.0));
        color += clear * aerial(air, tone, meet);
        lost += clear * lost_at(eye + dir * meet, meet);
        nearness += clear / meet;
        clear = 0.0;
    }
    // What the cloud leaves of the lost rock takes the middle tone of the sea round it, so the wall's
    // foot has no outline.
    if limitHit {
        if !met {
            bare = clear * (1.0 - fade.x - fade.y);
            clear -= bare;
        }
        color += clear * rock_mist(air, end);
        clear = bare;
    }
    let alpha = 1.0 - clear;
    if alpha < 0.001 {
        nearness = 0.0;
        return vec4f(0.0);
    }
    nearness /= alpha;
    return vec4f(color / alpha, alpha - lost);
}
// } march

/// The side in pixels of a tile whose sixteen groups of threads share its marches. In each round a
/// group marches one pixel of each square of 4 x 4 in the tile, so its threads all march together or
/// not at all, and the pixels that march in one frame stand scattered over the picture.
const TILE_SIDE: u32 = 32u;

/// \`v\` turned by the unit quaternion \`q\`.
fn turned(v: vec3f, q: vec4f) -> vec3f {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

/// The ray through a pixel's middle, in the camera's own axes, one meter along the view.
fn ray_of(pixel: vec2f) -> vec3f {
    let ndc = vec2f(pixel.x, block.drawn.y - pixel.y) / block.drawn.xy * 2.0 - 1.0;
    return vec3f(ndc.x * block.inverseProjection[0][0], ndc.y * block.inverseProjection[1][1], -1.0);
}

// order {
/// The turn of a round at which a pixel marches, from 0 to 15. Each square of 4 x 4 pixels has one
/// pixel for each turn, and the pixels of turns that follow each other stand far apart in it. A hash
/// of the square's place mixes the turns, so the picture shows no pattern.
fn rank_of(x: u32, y: u32) -> u32 {
    let order = ((x ^ y) & 1u) | ((y & 1u) << 1u) | (((x ^ y) & 2u) << 1u) | ((y & 2u) << 2u);
    return order ^ (square_hash(x >> 2u, y >> 2u) & 15u);
}

/// Where in the square of 4 x 4 pixels at (x, y) the pixel of the turn \`rank\` lies: its place along x
/// in the low two bits, and along y in the next two.
fn place_of(x: u32, y: u32, rank: u32) -> u32 {
    let order = rank ^ (square_hash(x, y) & 15u);
    let down = ((order >> 1u) & 1u) | ((order >> 2u) & 2u);
    let along = ((order & 1u) | ((order >> 1u) & 2u)) ^ down;
    return along | (down << 2u);
}

/// True when the turn \`rank\` marches in the frame \`frame\`, where \`turns\` frames share a round.
fn due(rank: u32, frame: u32, turns: u32) -> bool {
    return ((rank ^ frame) & (turns - 1u)) == 0u;
}
// } order

fn square_hash(x: u32, y: u32) -> u32 {
    return pixel_hash(vec2u(x, y));
}

fn due_now(rank: u32) -> bool {
    return due(rank, u32(block.way.w), u32(block.march.z));
}

/// The most of the air's tone and of the main light's color that a pixel of the sea sends back.
const MOST: vec2f = vec2f(2.5, 1.5);
/// The least of one over a distance that the sea keeps, and the times that it doubles up to the most.
const FARTHEST: f32 = 0.00048828125;
const DOUBLINGS: f32 = 10.0;

/// The four numbers of a pixel in eight bits each. The eye sees steps in dark cloud best, so the
/// first two take their roots, and one over the distance takes its logarithm.
fn packed(sea: vec4f) -> vec4f {
    let far = log2(max(sea.w, FARTHEST) / FARTHEST) / DOUBLINGS;
    return vec4f(sqrt(saturate(sea.xy / MOST)), sea.z, far);
}

/// One over the distance of the cloud that a pixel holds.
fn near_of(far: f32) -> f32 {
    return FARTHEST * exp2(far * DOUBLINGS);
}

/// Keeps a pixel's four numbers. Its last one stays over 0, so it never counts as empty.
fn keep(pixel: vec2u, sea: vec4f) {
    textureStore(output, pixel, 0, max(sea, vec4f(0.0, 0.0, 0.0, 1.0 / 255.0)));
}

/// Marches the open sea at a pixel and keeps it.
fn march_pixel(pixel: vec2u) {
    let ray = ray_of(vec2f(pixel) + 0.5);
    let dir = normalize(turned(ray, block.turn));
    let size = 2.0 * block.inverseProjection[1][1] / block.drawn.y;
    let cell = vec3u(pixel, u32(block.clock.x * 60.0));
    let random = pcg3d(cell);
    let jitter = f32(random.x) / 4294967295.0;
    let cloud = march(block.eye.xyz, dir, material.tone, size, jitter, 0.0, false, material.reach, material.reach, vec3f(0.0));
    // Less than one step of the eight bits, at random, so a smooth cloud shows no bands.
    let grain = (f32(random.y) / 4294967295.0 - 0.5) / 255.0;
    keep(pixel, packed(vec4f(cloud.rg * cloud.w, cloud.w, nearness)) + vec4f(grain, grain, 0.0, grain));
}

/// Where the last frame saw the cloud that a pixel's ray meets at one over the distance \`near\`, in
/// pixels, or a place outside the picture where it did not see it.
fn place_then(dir: vec3f, near: f32) -> vec2f {
    let away = block.turnThen * vec4f(-1.0, -1.0, -1.0, 1.0);
    let seen = turned(dir + block.way.xyz * near, away);
    if seen.z >= -1e-4 {
        return vec2f(-1.0);
    }
    let ndc = seen.xy / (-seen.z * vec2f(block.inverseProjection[0][0], block.inverseProjection[1][1]));
    return vec2f(ndc.x + 1.0, 1.0 - ndc.y) * 0.5 * block.drawn.xy;
}

fn kept_at(place: vec2f) -> vec4f {
    return textureSampleLevel(history, billows_sampler, clamp(place, vec2f(0.5), block.drawn.xy - 0.5) / block.drawn.xy, 0, 0.0);
}

/// The kept sea at a place in pixels, by the Catmull-Rom spline through the 4 x 4 pixels round it in
/// five reads. A sea that is read again in each frame of a flight keeps its detail this way.
fn kept_sharp(place: vec2f) -> vec4f {
    let center = floor(place - 0.5) + 0.5;
    let f = place - center;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let middle = center + w2 / w12;
    var sum = kept_at(middle) * (w12.x * w12.y);
    sum += kept_at(vec2f(middle.x, center.y - 1.0)) * (w12.x * w0.y);
    sum += kept_at(vec2f(center.x - 1.0, middle.y)) * (w0.x * w12.y);
    sum += kept_at(vec2f(center.x + 2.0, middle.y)) * (w3.x * w12.y);
    sum += kept_at(vec2f(middle.x, center.y + 2.0)) * (w12.x * w3.y);
    return sum / (w12.x * w12.y + w12.x * w0.y + w0.x * w12.y + w3.x * w12.y + w12.x * w3.y);
}

/// Carries a pixel's cloud over from the last frame, or marches it where the last frame did not see
/// it or holds nothing yet.
fn keep_pixel(pixel: vec2u) {
    let middle = vec2f(pixel) + 0.5;
    let ray = turned(ray_of(middle), block.turn);
    let dir = normalize(ray);
    // The pixel's own cloud of the last frame says how far the place moved. The cloud at that place
    // says it better, so the last look decides.
    var place = place_then(dir, near_of(textureLoad(history, pixel, 0, 0).w));
    for (var k = 0; k < 2; k++) {
        place = place_then(dir, near_of(kept_at(place).w));
    }
    // The last frame saw a place only between the middles of its outermost pixels. A read past them
    // repeats the edge, which would feed on itself where the sea comes into view slowly. The number is
    // a little under half a pixel, so that a still picture's own rounding marches nothing.
    let within = all(place >= vec2f(0.49)) && all(place <= block.drawn.xy - 0.49);
    let nearest = textureLoad(history, vec2u(clamp(place, vec2f(0.0), block.drawn.xy - 1.0)), 0, 0);
    if !within || nearest.w <= 0.0 {
        march_pixel(pixel);
        return;
    }
    keep(pixel, kept_sharp(place));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) local: vec3u, @builtin(global_invocation_id) id: vec3u) {
    // The maps have no layer before they are on the GPU.
    if block.layers.w < 0.0 || block.layers.z < 0.0 {
        return;
    }
    material = sea_values();
    let size = vec2u(block.drawn.xy);
    let tile = id.xy / TILE_SIDE;
    // A tile that the picture's edge cuts lacks some of its groups, so each of its pixels marches in
    // its own thread.
    let whole = all((tile + 1u) * TILE_SIDE <= size);
    let rank = (group.x & 3u) | ((group.y & 3u) << 2u);
    if whole && due_now(rank) {
        let square = tile * 8u + local.xy;
        let place = place_of(square.x, square.y, rank);
        march_pixel(square * 4u + vec2u(place & 3u, place >> 2u));
    }
    if any(id.xy >= size) {
        return;
    }
    if due_now(rank_of(id.x, id.y)) {
        if !whole {
            march_pixel(id.xy);
        }
        return;
    }
    keep_pixel(id.xy);
}
`;

/** The camera as the pass reads it: its place and its turn in the scene. */
export interface Eye {
	getPosition(out: number[]): void;
	getRotation(out: number[]): void;
}

/** The kept sea of a scene. */
export interface KeptSea {
	/** The pass's texture, which the cloud's material reads. */
	readonly texture: Texture;
	/** Takes the march's steps, and the size of the billow map. */
	fit(steps: number, texels: number): void;
	/**
	 * Works out the frame's round for a picture `tall` pixels high. Call it once per frame, after the
	 * camera moved. It returns what the material's `kept` takes: 0 while the sea is not `shown`, or
	 * else 1 and how much the material sharpens the sea.
	 */
	step(
		camera: Eye,
		toward: readonly number[],
		lit: number,
		clock: number,
		shown: boolean,
		tall: number,
	): number;
	/** Removes the pass and frees its memory. Take its texture from every material first. */
	remove(): void;
}

/** What the pass takes of the sea's own form. */
export interface SeaShape {
	/** How fast the clouds' map moves over the ground, in meters a second along x and z. */
	readonly drift: readonly [number, number];
	/** The place of each fall's foot in xz, west then east. */
	readonly falls: readonly number[];
	/** The height of the sea's highest tops, in meters. */
	readonly top: number;
}

/**
 * Makes the pass that keeps the open sea, which reads the `maps` of the billows and of the walls. At
 * most `most` frames share a round. A measurement that gives `held` holds every round at that many
 * frames, and only a cut marches every pixel. Where the engine steps the scene itself, as in hold
 * mode, every frame marches every pixel.
 */
export function keepSea(
	{ render, textures, engine }: Pick<SketchContext, 'render' | 'textures' | 'engine'>,
	maps: readonly [Texture, Texture],
	{ drift, falls, top }: SeaShape,
	most: number,
	held?: number,
): KeptSea {
	// The pass runs from the first frame on, so the loading waits for its shader and play does not.
	const pass = render.addPass({
		kind: 'compute',
		description: defineFeature({
			name: 'cloud-sea',
			frame: 'background',
			kind: 'compute',
			outputs: { sea: { default: 'black' } },
		}),
		wgsl: seaWgsl,
		format: 'rgba8unorm',
		scale: 1,
		history: true,
		textures: [...maps],
		name: 'cloud-sea',
	});
	// The pass's 30 free numbers, in the order of the shader's block from `turn` on.
	const values = new Array<number>(30).fill(0);
	for (let k = 0; k < falls.length; k++) values[24 + k] = falls[k] as number;
	const place = [0, 0, 0];
	const way = [0, 0, 0];
	const turn = [0, 0, 0, 1];
	const change: Change = { travel: 0, height: 0, seconds: 0, light: 0 };
	let running = true;
	// True once the values and the pass's texture hold the frame before.
	let known = false;
	let frame = 0;
	let keen = 0;
	return {
		texture: textures.fromPass(pass),
		fit(steps, texels) {
			values[20] = steps;
			values[21] = texels;
		},
		step(camera, toward, lit, clock, shown, tall) {
			camera.getPosition(place);
			camera.getRotation(turn);
			const seconds = clock - (values[11] as number);
			// The clouds move against their drift: the map's place under a point grows with the clock.
			for (let c = 0; c < 3; c++) way[c] = (place[c] as number) - (values[8 + c] as number);
			// The drift alone moves far cloud by little, so the camera's own way says how much softens.
			const own = Math.hypot(way[0] as number, way[1] as number, way[2] as number);
			way[0] = (way[0] as number) + drift[0] * seconds;
			way[2] = (way[2] as number) + drift[1] * seconds;
			change.travel = Math.hypot(way[0], way[1] as number, way[2]);
			change.height = (place[1] as number) - top;
			change.seconds = seconds;
			change.light =
				Math.hypot(
					(toward[0] as number) - (values[16] as number),
					(toward[1] as number) - (values[17] as number),
					(toward[2] as number) - (values[18] as number),
				) + Math.abs(lit - (values[19] as number));
			let turns = known ? turnsOf(most, change) : 1;
			if (held && turns > 1) turns = held;
			if (engine.held) turns = 1;
			// How far the camera turned, from the length between its two turns, where a turn and its
			// opposite are the same. Two equal turns give exactly 0. The angle between them would not:
			// their numbers have 32 bits, and near 0 an angle grows with the root of what they round off.
			let apart = 0;
			let against = 0;
			for (let c = 0; c < 4; c++) {
				apart += ((turn[c] as number) - (values[c] as number)) ** 2;
				against += ((turn[c] as number) + (values[c] as number)) ** 2;
			}
			const turned = 4 * Math.asin(Math.min(1, Math.sqrt(Math.min(apart, against)) / 2));
			const moved = own / Math.max(change.height, LEAST_HEIGHT) + turned;
			// Once the camera stops or starts, the softened pixels go or come over one round.
			const wanted = keenOf(turns, (moved * tall) / (2 * HALF_VIEW));
			keen += (wanted - keen) / turns;
			for (let c = 0; c < 4; c++) {
				values[4 + c] = values[c] as number;
				values[c] = turn[c] as number;
			}
			for (let c = 0; c < 3; c++) {
				values[8 + c] = place[c] as number;
				values[12 + c] = way[c] as number;
				values[16 + c] = toward[c] as number;
			}
			values[11] = clock;
			values[15] = frame;
			values[19] = lit;
			values[22] = turns;
			frame = (frame + 1) % 16;
			// A frame without the pass leaves its texture behind, so the next one marches every pixel.
			known = shown;
			if (shown !== running) render.setPassEnabled(pass, shown);
			running = shown;
			if (!shown) return 0;
			render.setPassUniforms(pass, values);
			return 1 + keen;
		},
		remove() {
			render.removePass(pass);
		},
	};
}
