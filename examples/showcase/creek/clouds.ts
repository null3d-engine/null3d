// The sea of cloud that the cliff stands in. The cloud is a field of heights: everything below a
// point's height is cloud. A map made in code holds round billows, each a cluster of domes heaped on
// larger domes, as cumulus tops are; two copies of it at two sizes and turns make the sea's tops, so
// no repeat shows. Against the walls the tops heap up, in places and not across the front wall that
// the opening view looks at, and far out they rise into towers past the horizon, so no view meets a
// level line. The sea moves on its own clocks apart from the wind: the two copies shear apart and
// rise, the billows swell and sink each at its own phase, and the far towers climb and fade, so a
// view shows a timelapse of the sea. A wisp of mist drifts across the walls' foot.
//
// One sphere round the camera draws the cloud: each pixel follows its view ray into the field and
// sums the cloud it passes, which gives soft, wispy edges where a ray grazes a billow, and stops at
// the scene's own surfaces, so the walls sink into the cloud with no line. A dome far round the
// camera carries the overcast above the horizon and the far sea past the ray's reach; the water's
// reflection draws the dome alone. Both take the air's color and the main light from the stage each
// frame, greyed and cast lilac, with the light's own warmth on the tops that face it.
import { math, type QualityPreset, type SketchContext, type Texture } from '@null3d/engine';
import { EFFECT_LAYER } from '../../lib/layers';
import { random } from '../../lib/procedural';
import type { Stage } from '../../lib/stage';
import { cloudSheetWgsl } from './cloud-sheet';
import { type Eye, type KeptSea, keepSea, TURNS } from './cloud-turns';
import { CLOUD_TOP, FALL, LIPS, rimRadius, streamSlope, streamZ, WATER } from './land';
import { STAGE } from './look';

/**
 * The cloud sea, in meters: the height of the sea's highest tops, how deep its billows run under
 * them, how far the tops heap up against the walls and rise into the far towers, how far a view ray
 * follows the cloud, and the dome's radius.
 */
export const CLOUD = {
	top: CLOUD_TOP,
	depth: 12,
	heap: 9,
	tower: 52,
	reach: 1500,
	dome: 1600,
} as const;
/**
 * The hidden floor of the cloud sea, in meters: how far it lies under the highest tops, and its
 * radius. The sun's shafts add their light down to the solid surface behind a pixel. Without a floor
 * that is far off over the open sea and near over a sunken wall, so the wall showed through the cloud
 * as a darker shape. The open sky takes that light only as far as the shafts reach, and a solid
 * surface takes more past it. So the floor draws nothing past their reach, where both take the same
 * light and no line shows. The radius holds that reach from every place that the camera can take.
 */
const FLOOR = { under: 5, radius: 420 } as const;
/** The steady speed that the air lets a fall's water reach, in meters a second, as the water add-on's. */
const FALL_TERMINAL = 15;
/** The seconds in which the air takes hold of falling water: the steady speed over gravity. */
const FALL_DRAG = FALL_TERMINAL / 9.81;

/**
 * How far out from its lip a fall's water is once it has fallen `drop` meters, after leaving at
 * `speed` meters a second. This follows the water add-on's fall path, where the air slows both the
 * water's way out and its fall, so the cloud meets the column where the add-on draws it.
 */
export function fallOut(speed: number, drop: number): number {
	const a = drop / (FALL_TERMINAL * FALL_DRAG);
	const seconds = FALL_DRAG * (a + Math.log1p(Math.sqrt(1 - Math.exp(-2 * a))));
	return speed * FALL_DRAG * (1 - Math.exp(-seconds / FALL_DRAG));
}

/**
 * Where a fall's column meets the cloud's top, in x and z, from what the scene passes the fall: the
 * way it leaves its lip (out along the creek's own line there), and the speed it leaves at.
 */
export function fallFoot(lip: number): [number, number] {
	const away = Math.sign(lip);
	const [dx, dz] = [away, away * streamSlope(lip)];
	const out = fallOut(FALL.speed, WATER - CLOUD_TOP) / Math.hypot(dx, dz);
	return [lip + dx * out, streamZ(lip) + dz * out];
}
/** The west fall's foot, then the east fall's, in x and z. */
const FALLS = [...fallFoot(LIPS.west), ...fallFoot(LIPS.east)] as const;
/** The width of the billow map's tile on the cloud, in meters, which the cloud's WGSL repeats. */
const TILE = 160;
/** The billow map's texels along each side at each preset. */
const MAP_SIZE: Record<QualityPreset, number> = { low: 256, medium: 256, high: 512, ultra: 512 };
/**
 * The most steps that a view ray takes through the cloud at each preset. High's march takes 48, the
 * performance helper's one look-safe cut: the sea's grain stays inside the animation, at about a
 * millisecond a frame.
 */
const STEPS: Record<QualityPreset, number> = { low: 48, medium: 56, high: 48, ultra: 80 };
/** How fast the billows drift, in meters a second along x and z. */
const DRIFT = [0.45, 0.2] as const;
/** The texels round the cliff's rim in the walls' map, one per bearing. */
export const RIM_TEXELS = 256;
/** The rim radii, in meters, that the walls' map stores in a byte: the lowest and the span. */
export const RIM_RANGE = { low: 18, span: 20 } as const;
/**
 * The bearings, in radians from +x toward +z, where the front wall faces the opening view: no heap
 * rises there, so the dark wall shows from the rim down to the frame's foot, as in the concept.
 */
export const FRONT = { middle: 1.03, half: 0.52, edge: 0.25 } as const;
/**
 * The domes of each layer of a billow: their radius in meters, how many stand on one tile, and how
 * far each sinks below the surface it stands on, as a share of its radius.
 */
const DOMES = [
	{ radius: [11, 22], count: 70, sink: 0.55 },
	{ radius: [4, 8], count: 420, sink: 0.6 },
	{ radius: [1.3, 2.6], count: 2600, sink: 0.65 },
] as const;

/** The faint lilac cast of the concept's cloud, never pure white. */
export const TINT = [0.93, 0.928, 1.155] as const;
/** The air's hue over the sea in twilight, at a luminance of one: the violet of the sky's horizon. */
const TWILIGHT_AIR = [1.107, 0.907, 1.6] as const;
/** The same light round sunset, at the same luminance: the warm glow that the low sun leaves. */
const SUNSET_AIR = [1.8, 0.833, 0.3] as const;
/** The sun's heights, as sines, between which the twilight on the sea turns from warm to violet. */
const SUNSET_AIR_FADES = [-0.03, 0.045] as const;
/**
 * The cloud's own light. `tone` is the color of the air on it, greyed a little toward its brightness
 * and cast a faint lilac, since a cloud is never as blue as the sky at the horizon. `warm` is what the
 * main light adds where it falls, and `lit` how far there is a main light at all.
 */
export interface CloudLight {
	tone: [number, number, number];
	warm: [number, number, number];
	lit: number;
}

/**
 * The cloud's light, written into `out`, from the air's color, the main light's color and the cloud's
 * tint. A colored main light, as the low sun's is, turns the whole cloud toward its own hue, so golden
 * hour keeps its warmth; the soft white light of the day leaves it lilac. The twilight's violet, from
 * 0 to 1, takes the place of the setting sun's hue as it comes in, so no hue jumps as the light goes.
 */
export function cloudLight(
	air: readonly [number, number, number],
	sun: readonly [number, number, number],
	tint: readonly [number, number, number],
	violet: number,
	out: CloudLight,
): void {
	const grey = luminanceOf(air);
	const peak = Math.max(sun[0], sun[1], sun[2]);
	out.lit = smooth(peak, 0, 0.05);
	const colored = (1 - Math.min(sun[0], sun[1], sun[2]) / Math.max(peak, 1e-4)) * out.lit;
	const turn = 0.3 * colored * (1 - violet);
	const level = Math.max(luminanceOf(sun), 1e-3 * peak, 1e-7);
	for (let c = 0; c < 3; c++) {
		const cast = tint[c] as number;
		const hue = (sun[c] as number) / level;
		out.tone[c] = math.lerp(grey, air[c] as number, 0.7) * cast * math.lerp(1, hue, turn);
		out.warm[c] = (sun[c] as number) * cast * 0.3;
	}
}

/** The luminance of a linear color. */
const luminanceOf = (c: readonly [number, number, number]): number =>
	0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * The cloud itself, drawn on the inside of a sphere round the camera with no depth test, so every
 * pixel runs once. A ray starts where it can first meet cloud and ends at the scene's surface.
 */
const cloudWgsl = /* wgsl */ `
#import null3d::noise::{pcg3d}

struct Uniforms {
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
    clock: f32,
    fine: f32,
    falls: vec4f,
    kept: f32,
}

var billows: texture_2d<f32>;
var walls: texture_2d<f32>;
/// The open sea that the pass keeps from frame to frame (cloud-turns.ts).
var keptSea: texture_2d<f32>;

/// The billow map at a place, at a mip level.
fn billow(uv: vec2f, lod: f32) -> vec4f {
    return textureSampleLevel(billows, billowsSampler, uv, lod);
}

/// The walls' map at a bearing, from 0 to 1 round the cliff.
fn rim(turn: f32) -> vec4f {
    return textureSampleLevel(walls, wallsSampler, vec2f(turn, 0.5), 0.0);
}

/// The clouds' own clock: the sketch time, or the time that a measurement holds the clouds at.
fn cloud_clock() -> f32 {
    return select(frame.time, material.clock, material.clock >= 0.0);
}

// The pass that keeps the sea holds the same copy of the text from here to the end of the march
// (cloud-turns.ts), and a test compares them.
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

/// How far the rock at a point is lost in the cloud, from 0 to 1: first into the sea, which the view
/// ray \`dir\` then meets behind it, then into the thin mist that hangs before it. Last, how far
/// before the rock the ray passes the smooth line that the fade is read on, in meters.
fn rock_fade(rock: vec3f, dir: vec3f) -> vec3f {
    if length(rock.xz) >= NEAR {
        return vec3f(0.0);
    }
    // Every pixel reads the fade where its ray passes one smooth line before the wall. A crag and the
    // cleft beside it then fade as one, so no outline shows and no strip of mist stands up in a cleft.
    let ahead = max(leave_disc(rock.xz, -dir.xz, wall_at(rock.xz).x + CRAGS), 0.0);
    let at = rock - dir * ahead;
    let wet = near_falls(at.xz, vec2f(1.0), 5.0, 18.0);
    let along = atan2(at.z, at.x) * 24.0;
    let slow = billow(vec2f(along, (at.y - cloud_clock() * 0.2) * 1.6) / 52.0, 1.0).r;
    let fine_tongue = billow(vec2f(along + 17.0, (at.y - cloud_clock() * 0.35) * 1.3) / 19.0, 1.0).b;
    // The mist is whole a little over the cloud's own level, where no edge of rock may show, and climbs
    // the wall in slow, uneven tongues. Round a fall's foot it climbs less, so the dark wall behind the
    // bright spray still shows. The east fall ends higher, so the mist starts higher there and covers
    // the water's torn end.
    let climb = mix(1.5, 4.5, saturate(0.75 * slow + 0.35 * fine_tongue)) * (1.0 - 0.3 * wet);
    let torn = near_falls(at.xz, vec2f(0.0, 1.0), 5.0, 18.0);
    let top = material.top - sunk_at(at.xz);
    // Rock that a ray meets in clear air would end at the hidden floor on a cut line. So the rock's own
    // height counts too, and it is all cloud at the floor.
    let low = (rock.y - (material.top - FLOOR_UNDER)) / climb;
    let floored = 1.0 - smoothstep(0.0, 1.0, low);
    let sea = max(1.0 - smoothstep(0.0, 1.0, (at.y - (top + 1.5 + torn)) / climb), floored);
    // Over the cloud's own height at the wall, a thin mist grows slowly downward where the wisps
    // stand, so the rock pales over several meters before the cloud hides it.
    let over = clamp((at.y - max(cloud_at(at, 1.0).x, top)) / 4.5, 0.0, 1.0);
    let thin = 0.92 * (1.0 - over) * (1.0 - over) * standing(at.xz, at.y - (top - 2.0));
    return vec3f(sea, max(thin - sea, 0.0), ahead);
}

/// The most of the air's tone and of the main light's color that the kept sea holds, as the pass has it.
const MOST: vec2f = vec2f(2.5, 1.5);

/// The kept sea at a pixel, sharpened by \`keen\` against its four neighbours and never past them. The
/// pass reads a sea that moves through a filter, which softens its edges, and this gives them back.
fn kept_sea(pixel: vec2i, keen: f32) -> vec4f {
    let here = textureLoad(keptSea, pixel, 0);
    if keen <= 0.0 || here.w <= 0.0 {
        return here;
    }
    let last = vec2i(frame.resolution) - 1;
    let west = textureLoad(keptSea, vec2i(max(pixel.x - 1, 0), pixel.y), 0);
    let east = textureLoad(keptSea, vec2i(min(pixel.x + 1, last.x), pixel.y), 0);
    let north = textureLoad(keptSea, vec2i(pixel.x, max(pixel.y - 1, 0)), 0);
    let south = textureLoad(keptSea, vec2i(pixel.x, min(pixel.y + 1, last.y)), 0);
    let least = min(here, min(min(west, east), min(north, south)));
    let most = max(here, max(max(west, east), max(north, south)));
    let sharp = here + (here - (west + east + north + south) * 0.25) * keen;
    return clamp(sharp, least, most);
}

/// The color and the opacity of a kept pixel under the ray's own air and the main light of now. The
/// pass holds both shares as they add to the picture, and the blend takes the color of whole cloud.
fn kept_color(held: vec4f, air: vec3f, warm: vec3f) -> vec4f {
    if held.z < 0.002 {
        return vec4f(0.0);
    }
    let share = held.xy * held.xy * MOST / held.z;
    return vec4f(air * share.x + warm * share.y, held.z);
}

fn unlit(input: SurfaceInput) -> vec4f {
    // The reference march sends each frame's ray through another place in the pixel, so the frames'
    // average covers the pixel's area; the tier's ray passes through its middle.
    let fine = material.fine;
    let reference = fine > 1.0;
    let seed = vec3f(pcg3d(vec3u(vec2u(input.fragCoord.xy), frame.index))) / 4294967295.0;
    let shift = select(vec2f(0.0), seed.xy - 0.5, reference);
    let across = dpdx(input.relativePosition);
    let down = dpdy(input.relativePosition);
    let dir = normalize(input.relativePosition + across * shift.x + down * shift.y);
    let eye = camera.position;
    let air = tone_at(dir);
    // The ray ends at the scene's own surface: the copy of the depth holds the distance along the
    // view, which the ray covers at its angle to the view. Where nothing drew, it reads 0, and the
    // ray runs to its reach.
    let uv = input.fragCoord.xy / frame.resolution;
    let forward = max(-(camera.view * vec4f(dir, 0.0)).z, 1e-3);
    // The sea's hidden floor counts as open air, so the cloud runs on through it.
    let solid = sceneDistance(uv);
    let open = eye.y + dir.y * solid / forward < material.top - FLOOR_UNDER;
    let behind = select(solid, 0.0, open);
    let end = select(material.reach, min(behind / forward, material.reach), behind > 0.0);
    let limitHit = behind > 0.0;
    // Nothing of the scene ends a ray over the open sea, so its cloud is the one that the pass keeps
    // from frame to frame. The pass keeps how much of the air's tone and of the main light's color the
    // cloud sends back, since the ray's own tone comes fresh here. A pixel that holds nothing yet, as
    // before the pass first runs, marches here.
    if material.kept > 0.0 && !limitHit {
        let held = kept_sea(vec2i(input.fragCoord.xy), material.kept - 1.0);
        if held.w > 0.0 {
            return kept_color(held, air, material.warm);
        }
    }
    // The ray ends at the scene's surface by its depth averaged over a small ring of pixels round
    // this one. Where one crag stands in front of another, the cloud before them then thickens
    // smoothly across the crag's edge, so a face veiled by the cloud shows no cut outline. A pixel
    // of the ring that sees past the rock into open cloud, much farther off, stays out of the
    // average, so the rock's own outline against the cloud keeps its edge.
    let texel_uv = 1.0 / frame.resolution;
    var sum = end;
    var count = 1.0;
    for (var k = 0; k < 8 && limitHit; k++) {
        let angle = f32(k) * 0.7853982;
        let b = sceneDistance(uv + vec2f(cos(angle), sin(angle)) * 2.5 * texel_uv);
        let e = select(material.reach, min(b / forward, material.reach), b > 0.0);
        let close = abs(e - end) < 20.0;
        sum += select(0.0, e, close);
        count += select(0.0, 1.0, close);
    }
    // The rock fades into the cloud by its height, and past it the ray runs on through the rock. It
    // then meets the same tops as the rays beside the wall, so the wall is lost in the sea and its
    // outline leaves no cut shape there.
    var fade = vec3f(0.0);
    if limitHit && end < NEAR * 3.0 {
        fade = rock_fade(eye + dir * end, dir);
    }
    let rock = sum / count;
    // The size of a pixel on the cloud per meter of distance, for the map's mip level.
    let pixel = 2.0 / (camera.projection[1][1] * frame.resolution.y);
    // Each pixel starts its steps a different share of one step in, so the steps through thin mist
    // leave no rings. The share changes with the sketch time, which a held frame holds, so a
    // held picture draws the same each time.
    let cell = vec3u(vec2u(input.fragCoord.xy), u32(frame.time * 60.0));
    let jitter = f32(pcg3d(cell).x) / 4294967295.0;
    return march(eye, dir, air, pixel, jitter, seed.z, limitHit, end, rock, fade);
}
`;

/**
 * The sea's hidden floor, in the cloud's own middle tone. The cloud covers it, and an edge pixel
 * that takes a part of it shows cloud there.
 */
const floorWgsl = /* wgsl */ `
struct Uniforms {
    tone: vec3f,
    shafts: f32,
    warm: vec3f,
    rest: vec3f,
}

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

fn unlit(input: SurfaceInput) -> vec4f {
    let along = -(camera.view * vec4f(input.relativePosition, 0.0)).z;
    let air = tone_at(normalize(input.relativePosition));
    let tone = aerial(air, cloud_color(air, 0.6, 0.0), length(input.relativePosition));
    return vec4f(tone, step(along, material.shafts));
}
`;

/**
 * The dome far round the camera: the overcast above the horizon, thinning to the sky's own cloud
 * overhead, and the far sea below it past the reach of the cloud's rays.
 */
const domeWgsl = /* wgsl */ `
struct Uniforms {
    tone: vec3f,
    top: f32,
    toward: vec3f,
    reach: f32,
    warm: vec3f,
    twilight: f32,
    rest: vec3f,
    clear: f32,
    bright: f32,
    glow: f32,
    sunk: f32,
    dim: f32,
}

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

// far sea {
/// The share of the rays' reach at which the marched cloud has melted into the dome, as its lost_at.
const MELTED: f32 = 0.9;

/// The mean color of the far sea before the air's haze, where the marched cloud has melted into the
/// dome. The higher the main light stands, the more of it the billows send back, and a view away from
/// the light sees a little more of it. \`down\` is how far under the horizon that place lies, as a
/// slope: a low camera looks along the bright tops, and a high one also into the hollows. A test
/// marches that sea and holds these numbers to it.
fn far_sea(tone: vec3f, dir: vec3f, down: f32) -> vec3f {
    let height = max(material.toward.y, 0.0);
    let lit = 0.0065 + 0.613 * height - 0.01 * dot(dir.xz, material.toward.xz);
    return tone * (1.21 - 7.8 * down + 0.115 * height) + material.warm * lit * (1.07 - 2.0 * down);
}

/// How far under the horizon the place lies where the sea has melted, as a slope, from a camera at the
/// height \`eye\`.
fn melted_down(eye: f32) -> f32 {
    return max(eye - material.top, 0.0) / (material.reach * MELTED);
}
// } far sea

/// The twilight's linear colors: overhead, and over the place of the low sun.
const AFTERGLOW_HIGH: vec3f = vec3f(0.0057, 0.0087, 0.0217);
const AFTERGLOW_SUN: vec3f = vec3f(0.12, 0.045, 0.012);

fn unlit(input: SurfaceInput) -> vec4f {
    let dir = normalize(input.relativePosition);
    // The air stays thick at the horizon, where it sinks the walls into cloud, and thins fast above
    // so the sun, the moon and the stars show through, behind the sky's own clouds. Under an open sky
    // the band lies lower and thinner, so the sky's own blue comes down to the sea of cloud, and it
    // starts as thick as the sea ends, so no line shows between them.
    // The band is whole at the horizon and lets the sky through little by little above it: the sky
    // behind it changes at once there, and a low sun would draw that change as a line.
    let thick = mix(1.0, 0.92, smoothstep(0.0, 0.08, dir.y)) * (1.0 - smoothstep(0.0, 0.22, dir.y));
    let haze = mix(thick, exp(-max(dir.y - 0.03, 0.0) / 0.05), material.clear);
    // Under the horizon lies the far sea, which the marched cloud melts into before its rays end. So
    // the dome shows there what that sea shows on average, faded by the air, and no line stands at its
    // edge. Over the horizon the overcast takes its place: billows' tops, farther and farther off.
    let air = tone_at(dir);
    let down = melted_down(camera.position.y);
    let rise = smoothstep(0.0, 0.08, dir.y);
    let color = mix(far_sea(air, dir, down), cloud_color(air, 0.8, 0.25 * max(material.toward.y, 0.0)), rise);
    let distance = material.reach * mix(MELTED, 3.0, rise);
    // Above the horizon the overcast is a step darker than the far cloud's lit tops, so the towers
    // stand out against it, and darker again overhead.
    let overhead = mix(1.0, 0.94, smoothstep(0.0, 0.1, dir.y)) - 0.1 * smoothstep(0.1, 1.0, dir.y);
    // An open sky's haze is the air itself, pale and blue, where the overcast's is the cloud's lilac.
    // It starts where the sea has melted away, which lies nearer to the horizon the lower the camera is.
    let open = material.clear * smoothstep(0.0, 0.03, dir.y + down);
    let blue = mix(vec3f(0.28, 0.72, 1.9), vec3f(0.06, 0.42, 2.0), smoothstep(0.35, 0.8, dir.y));
    let pale = material.bright * mix(vec3f(1.7, 2.3, 3.0), blue, pow(smoothstep(-0.03, 0.34, dir.y), 0.6));
    let day = mix(aerial(air, color, distance) * overhead, pale, open);
    // Higher up it lends the sky a deep, clear blue.
    let deep = 0.88 * open * smoothstep(0.02, 0.2, dir.y);
    // In twilight a thin layer lies over the sky: the sea's own violet at the horizon, so neither
    // stands out from the other there, that deepens to blue overhead. The sky's own clouds, the moon
    // and the first stars show through it.
    let high = smoothstep(0.0, 0.45, dir.y);
    let over = smoothstep(-0.03, 0.04, dir.y);
    let bands = mix(1.25 * air, AFTERGLOW_HIGH * material.dim, high);
    let layer = material.twilight * over * mix(0.75, 0.45, high);
    let under = max(haze, deep);
    let alpha = 1.0 - (1.0 - under) * (1.0 - layer);
    // Rose and gold lie wide along the horizon over the place where the sun sets or rises, whatever
    // light the scene has. The band sinks with the sun.
    let side = saturate(dot(normalize(dir.xz + vec2f(1e-5)), material.rest.xy) * 0.5 + 0.5);
    let low = exp(-max(dir.y, 0.0) * mix(7.0, 20.0, material.sunk));
    // The glow lies in the air before the far sea too, so it fades out a little farther under the
    // horizon, where the sea still covers most of the dome. Ending sooner, it would leave the sea's own
    // dark color under a bright sky, and the change between them would show as a line.
    let lifted = smoothstep(-0.045, 0.04, dir.y);
    let warm = AFTERGLOW_SUN * low * side * side * side * material.glow * lifted;
    return vec4f((day * under * (1.0 - layer) + bands * layer) / max(alpha, 1e-3) + warm, alpha);
}
`;

/**
 * How far under the horizon the sun is when its glow is gone, as the sine of its depth: five
 * degrees, before the moon starts to light the scene.
 */
export const GLOW_END = 0.087;
/** How high the sun stands when its glow starts to show, as the sine of its height. */
const GLOW_START = 0.07;

/** The most of the set sun's warm light that the clouds straight below it hold, from 0 to 1. */
const REST_SHARE = 0.85;

/** The low sun's glow: how strong it is, from 0 to 1, and how far the sun has sunk toward its end. */
export interface SunGlow {
	share: number;
	sunk: number;
}

/**
 * The rose and gold of the low sun's sky at a height of the sun, as the sine of its elevation,
 * written into `out`. It is whole as the sun's disc crosses the horizon and only fades from there,
 * so nothing brightens after sunset. It falls fastest at first, faster than a lens opens for the
 * dusk. Dawn runs the same way back.
 */
export function sunGlow(height: number, out: SunGlow): SunGlow {
	out.sunk = Math.min(1, Math.max(0, -height / GLOW_END));
	out.share = (1 - smooth(height, 0, GLOW_START)) * (1 - out.sunk) ** 2;
	return out;
}

/** The sun's depth, as a sine, at which the twilight starts to give way to the night and is gone. */
const TWILIGHT_END = [0.15, 0.3] as const;

/**
 * How many times the horizon's air lights the sea of cloud, by the sun's depth, as a sine: evenly
 * spaced readings, the first with the sun still up. It rises as the sun's own light goes, and then
 * falls about as slowly as the garden's own light does, so the sea stays beside the pale sand in
 * brightness until the moon takes over.
 */
const SEA_LIFT = [
	1, 4.12, 7.6, 11.9, 10.76, 9.95, 9.4, 8.61, 7.83, 6.94, 5.73, 4.49, 3.35, 2.41, 1.72, 1.36, 1.13,
	1,
] as const;
/** The depth of the first reading, and the depth between two. */
const SEA_LIFT_AT = { first: -0.045, step: 0.0225 } as const;

/** The light of the twilight sky. */
export interface Twilight {
	/** How much of its violet the sky and the sea take, whole from sunset until the sky darkens. */
	share: number;
	/** How much of the sunset's warmth its light on the sea of cloud keeps, from 0 to 1. */
	warmth: number;
	/** How bright its layer over the sky is. */
	dim: number;
	/** How many times the horizon's air lights the sea of cloud. */
	sea: number;
}

/**
 * The twilight at a height of the sun, as the sine of its elevation, written into `out`. With the
 * sun down the whole sky lights the sea, until the moon does. The lens opens as the sun sinks, and
 * each value fades so that nothing brightens from sunset until the twilight ends. From there the
 * climbing moon lights the sea a little more each hour.
 */
export function twilight(height: number, out: Twilight): Twilight {
	const depth = Math.max(0, -height);
	const lasts = 1 - smooth(depth, TWILIGHT_END[0], TWILIGHT_END[1]);
	out.share = (1 - smooth(height, 0, GLOW_START)) * lasts;
	out.warmth = smooth(height, SUNSET_AIR_FADES[0], SUNSET_AIR_FADES[1]);
	out.dim = Math.exp(-depth / 0.13);
	const at = (-height - SEA_LIFT_AT.first) / SEA_LIFT_AT.step;
	const from = Math.min(SEA_LIFT.length - 2, Math.max(0, Math.floor(at)));
	const share = Math.min(1, Math.max(0, at - from));
	out.sea = math.lerp(SEA_LIFT[from] as number, SEA_LIFT[from + 1] as number, share);
	return out;
}

/**
 * The air's linear color that lights the sea of cloud, written into `out`: the horizon's own, turned
 * to the twilight's hue and raised by what the twilight sky gives. The twilight starts as warm as the
 * low sun's light that it takes over from, and then turns violet, so the sea changes its color
 * evenly while the sun sets. `outdoors` is 0 in the studio.
 */
export function seaAir(
	air: readonly [number, number, number],
	dusk: Readonly<Twilight>,
	outdoors: number,
	out: [number, number, number],
): void {
	const luminance = luminanceOf(air);
	const violet = dusk.share * outdoors;
	const lit = math.lerp(1, dusk.sea, outdoors);
	for (let c = 0; c < 3; c++) {
		const hue = math.lerp(TWILIGHT_AIR[c] as number, SUNSET_AIR[c] as number, dusk.warmth);
		out[c] = math.lerp(air[c] as number, luminance * hue, violet) * lit;
	}
}

/** The cloud sea round the cliff, and what each frame and preset change on it. */
export interface Clouds {
	/**
	 * Gives the clouds the air's linear color at the horizon, the main light and the direction toward
	 * the sun itself, from the stage.
	 */
	update(
		air: readonly [number, number, number],
		light: Stage['light'],
		sunToward: Stage['sunToward'],
	): void;
	/** Sets how much of the picture is outdoors, from 0 in the studio to 1: only there is a twilight. */
	setOutdoors(share: number): void;
	/** Sets how open the sky is, from 0 under the overcast to 1, which thins the haze over the horizon. */
	setClear(share: number): void;
	/** Takes a preset's march: fewer steps on weaker devices. */
	fit(preset: QualityPreset): void;
	/**
	 * Draws the marched cloud, or the one sheet of it while the lowest quality tier applies, and carries
	 * the open sea on to the camera's new view. Call once per frame, after the camera moved.
	 */
	step(camera: Eye): void;
}

/** A smooth step from 0 at `a` to 1 at `b`. */
const smooth = (x: number, a: number, b: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/**
 * The steepest slope of the billow map, as a share of its whole height in each meter. A dome that
 * overhangs the edge of the one under it ends in a wall, which draws as a flat slab with one light
 * down its whole side.
 */
export const STEEPEST = 0.07;

/**
 * Fills the foot of every wall in a repeating field of heights with a slope, so no height drops by
 * more than `drop` from one texel to the next.
 */
function easeSlopes(field: Float32Array, size: number, drop: number): void {
	const far = drop * Math.SQRT2;
	// Two sweeps from each corner carry a slope across the tile's edges.
	for (let pass = 0; pass < 4; pass++) {
		const step = pass % 2 === 0 ? 1 : -1;
		for (let n = 0; n < size * size; n++) {
			const at = step > 0 ? n : size * size - 1 - n;
			const i = at % size;
			const row = at - i;
			const last = (row - step * size + size * size) % (size * size);
			const back = (i - step + size) % size;
			const next = (i + step + size) % size;
			field[at] = Math.max(
				field[at] as number,
				(field[row + back] as number) - drop,
				(field[last + i] as number) - drop,
				(field[last + back] as number) - far,
				(field[last + next] as number) - far,
			);
		}
	}
}

/**
 * One field of billows on a square tile that repeats: domes heaped in layers, each dome of a layer
 * sinking part way into the surface that the layers below made, as the rounded tops of cumulus do.
 * The heights are scaled to 0 at the lowest point and 1 at the highest, and no side is a wall.
 */
export function billowField(size: number, seed: number): Float32Array {
	const next = random(seed);
	const texel = TILE / size;
	const field = new Float32Array(size * size);
	const at = (x: number, z: number) => {
		const i = ((Math.round(x / texel) % size) + size) % size;
		const j = ((Math.round(z / texel) % size) + size) % size;
		return field[j * size + i] as number;
	};
	for (const layer of DOMES) {
		const count = layer.count;
		for (let k = 0; k < count; k++) {
			const cx = next() * TILE;
			const cz = next() * TILE;
			const r = layer.radius[0] + (layer.radius[1] - layer.radius[0]) * next();
			const cy = at(cx, cz) - r * layer.sink;
			const span = Math.ceil(r / texel);
			const ci = Math.round(cx / texel);
			const cj = Math.round(cz / texel);
			for (let dj = -span; dj <= span; dj++)
				for (let di = -span; di <= span; di++) {
					const dx = (ci + di) * texel - cx;
					const dz = (cj + dj) * texel - cz;
					const d2 = r * r - dx * dx - dz * dz;
					if (d2 <= 0) continue;
					const i = (((ci + di) % size) + size) % size;
					const j = (((cj + dj) % size) + size) % size;
					const h = cy + Math.sqrt(d2);
					if (h > (field[j * size + i] as number)) field[j * size + i] = h;
				}
		}
	}
	let low = Infinity;
	let high = -Infinity;
	for (const h of field) {
		low = Math.min(low, h);
		high = Math.max(high, h);
	}
	for (let i = 0; i < field.length; i++) field[i] = ((field[i] as number) - low) / (high - low);
	easeSlopes(field, size, STEEPEST * texel);
	return field;
}

/**
 * Streaks of a value noise on a tile that repeats, from 0 to 1, for the mist's wisps: a few octaves
 * on lattices that divide the tile, so its edges meet.
 */
export function streakField(size: number, seed: number): Float32Array {
	const next = random(seed);
	const field = new Float32Array(size * size);
	let weight = 0;
	for (const [cells, share] of [
		[8, 0.5],
		[16, 0.3],
		[32, 0.2],
	] as const) {
		const lattice = Float32Array.from({ length: cells * cells }, () => next());
		const value = (i: number, j: number) =>
			lattice[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)] as number;
		for (let j = 0; j < size; j++)
			for (let i = 0; i < size; i++) {
				const x = (i / size) * cells;
				const z = (j / size) * cells;
				const i0 = Math.floor(x);
				const j0 = Math.floor(z);
				const fx = smooth(x - i0, 0, 1);
				const fz = smooth(z - j0, 0, 1);
				const top = value(i0, j0) + (value(i0 + 1, j0) - value(i0, j0)) * fx;
				const bottom = value(i0, j0 + 1) + (value(i0 + 1, j0 + 1) - value(i0, j0 + 1)) * fx;
				field[j * size + i] = (field[j * size + i] as number) + (top + (bottom - top) * fz) * share;
			}
		weight += share;
	}
	for (let i = 0; i < field.length; i++) field[i] = (field[i] as number) / weight;
	return field;
}

/** The billow map's texels at a size: two fields of billows and the mist's streaks. */
export function billowData(size: number): Uint8Array<ArrayBuffer> {
	const sea = billowField(size, 211);
	const swell = billowField(size, 307);
	const streaks = streakField(size, 401);
	const data = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i++) {
		data[i * 4] = Math.round((sea[i] as number) * 255);
		data[i * 4 + 1] = Math.round((swell[i] as number) * 255);
		data[i * 4 + 2] = Math.round((streaks[i] as number) * 255);
		data[i * 4 + 3] = 255;
	}
	return data;
}

/** The shortest turn between two bearings, in radians. */
const turnBetween = (a: number, b: number) =>
	Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/**
 * The walls' map round the cliff, one texel per bearing: the rim's radius, how high the tops heap
 * against the wall there, how thick the mist at its foot drifts, and how much of the front wall
 * the bearing is.
 */
export function wallData(): Uint8Array {
	const next = random(509);
	// The concept's heaps: high against the west wall past the headland, along the back walls
	// behind the island, and up the east wall beside the east fall; a few smaller ones elsewhere.
	const bumps = [
		{ at: -2.4, width: 0.35, height: 1 },
		{ at: -1.6, width: 0.8, height: 0.9 },
		{ at: 0.2, width: 0.45, height: 0.7 },
		...Array.from({ length: 5 }, () => ({
			at: next() * Math.PI * 2,
			width: 0.25 + 0.35 * next(),
			height: 0.3 + 0.4 * next(),
		})),
	];
	const data = new Uint8Array(RIM_TEXELS * 4);
	for (let k = 0; k < RIM_TEXELS; k++) {
		const bearing = (k / RIM_TEXELS - 0.5) * Math.PI * 2;
		let heap = 0.15;
		for (const bump of bumps)
			heap = Math.max(
				heap,
				bump.height * Math.exp(-((turnBetween(bearing, bump.at) / bump.width) ** 2)),
			);
		const front =
			1 - smooth(turnBetween(bearing, FRONT.middle), FRONT.half, FRONT.half + FRONT.edge);
		const mist = 0.55 + 0.45 * Math.sin(bearing * 3 + 1.1) ** 2;
		// A radius past the stored range keeps to its end rather than wrapping round the byte.
		const rim = (rimRadius(bearing) - RIM_RANGE.low) / RIM_RANGE.span;
		data[k * 4] = Math.round(Math.min(Math.max(rim, 0), 1) * 255);
		data[k * 4 + 1] = Math.round(heap * (1 - front) * 255);
		data[k * 4 + 2] = Math.round(mist * (1 - 0.35 * front) * 255);
		data[k * 4 + 3] = Math.round(front * 255);
	}
	return data;
}

/** The walls' map as a texture, read by bearing round the cliff. */
function wallMap(ctx: SketchContext): Texture {
	return ctx.textures.fromData({
		width: RIM_TEXELS,
		height: 1,
		data: wallData(),
		colorSpace: 'linear',
		wrap: ['repeat', 'clamp'],
	});
}

/**
 * How the clouds draw: the reach of the light shafts over them, and for a measurement the time that
 * holds them still, the reference march, or no cloud at all beside its dome.
 */
export interface CloudOptions {
	/** The sketch time, in seconds, that the clouds stay at, so a live page reads still clouds. */
	clock?: number;
	/**
	 * True marches the reference: steps a share of the tier's long, a new start within the first
	 * short step and a new place in the pixel in each frame, so the frames' average holds no grain.
	 */
	reference?: boolean;
	/** True leaves the cloud out and keeps its dome, for the picture that the cloud covers. */
	hidden?: boolean;
	/** How far from the camera the light shafts reach, in meters: the garden's own unless given. */
	shafts?: number;
	/**
	 * The frames that share a round of the kept sea at High: 2, 4, 8 or 16 whatever the speed, and only
	 * a cut marches every pixel. 1 keeps no sea, so the material marches every pixel in every frame.
	 */
	turns?: number;
}

/** How many times shorter the reference march's steps are than the tier's, and how many more. */
export const REFERENCE_FINE = 8;

/** Makes the cloud sea and its far dome. */
export async function createClouds(
	ctx: SketchContext,
	preset: QualityPreset,
	options: CloudOptions = {},
): Promise<Clouds> {
	const { scene, geometry, materials } = ctx;
	const air: [number, number, number] = [0.6, 0.62, 0.66];
	const toward: [number, number, number] = [0, 1, 0];
	const sun: [number, number, number] = [0, 0, 0];
	// The set sun's bearing, and how much of its last warm light the clouds on its side hold.
	const rest: [number, number, number] = [0, 1, 0];
	const light: CloudLight = { tone: [0, 0, 0], warm: [0, 0, 0], lit: 0 };
	const { tone, warm } = light;
	// The sky's evening values, kept and written in place, so a frame allocates nothing.
	const dusk: Twilight = { share: 0, warmth: 0, dim: 1, sea: 1 };
	const glow: SunGlow = { share: 0, sunk: 0 };
	// The billow map follows the preset: its texels at each size are built once and kept, so a
	// preset that changes back and forth builds nothing again.
	const built = new Map<number, Uint8Array<ArrayBuffer>>();
	const billowsAt = (size: number) => {
		let data = built.get(size);
		if (!data) {
			data = billowData(size);
			built.set(size, data);
		}
		return data;
	};
	let size = MAP_SIZE[preset];
	const billows = ctx.textures.fromData({
		width: size,
		height: size,
		data: billowsAt(size),
		colorSpace: 'linear',
		wrap: 'repeat',
		mipmaps: true,
	});
	const wallsMap = wallMap(ctx);
	// The shader material of the marched cloud, which reads the kept sea where there is one.
	const march = (kept: KeptSea | undefined) =>
		materials.shader({
			wgsl: cloudWgsl,
			fog: false,
			alphaMode: 'blend',
			depthWrite: false,
			depthTest: false,
			doubleSided: true,
			forceSinglePass: true,
			sceneInputs: ['sceneDepth'],
			// Without a pass the material never reads the last map, so any texture stands there.
			textures: { billows, walls: wallsMap, keptSea: kept?.texture ?? wallsMap },
			uniforms: {
				tone,
				toward,
				warm,
				rest,
				top: CLOUD.top,
				depth: CLOUD.depth,
				heap: CLOUD.heap,
				tower: CLOUD.tower,
				drift: [...DRIFT] as [number, number],
				steps: STEPS[preset],
				reach: CLOUD.reach,
				texels: size,
				falls: [...FALLS] as [number, number, number, number],
				kept: 0,
				lit: light.lit,
				clock: options.clock ?? -1,
				fine: options.reference ? REFERENCE_FINE : 1,
			},
		});
	// WebGL2 has no compute pass, so the material marches every pixel there. So does the reference.
	const keeps = !(
		options.hidden ||
		options.reference ||
		options.turns === 1 ||
		ctx.engine.capabilities.tier === 'webgl2'
	);
	/** The sea that the pass keeps at a preset, or undefined where the material marches every pixel. */
	const keepAt = (at: QualityPreset): KeptSea | undefined => {
		if (!keeps || TURNS[at] === 1) return undefined;
		const shape = { drift: DRIFT, falls: FALLS, top: CLOUD.top };
		return keepSea(ctx, [billows, wallsMap], shape, TURNS[at], options.turns);
	};
	let kept = keepAt(preset);
	let cloud = march(kept);
	const sheet = materials.shader({
		wgsl: cloudSheetWgsl,
		fog: false,
		alphaMode: 'blend',
		depthWrite: false,
		depthTest: false,
		doubleSided: true,
		forceSinglePass: true,
		sceneInputs: ['sceneDepth'],
		textures: { billows, walls: wallsMap },
		uniforms: {
			tone,
			toward,
			warm,
			rest,
			top: CLOUD.top,
			depth: CLOUD.depth,
			heap: CLOUD.heap,
			tower: CLOUD.tower,
			drift: [...DRIFT] as [number, number],
			reach: CLOUD.reach,
			texels: size,
			lit: 0,
			clock: options.clock ?? -1,
			rim: RIM_RANGE.low,
			rims: RIM_RANGE.span,
		},
	});
	// The cloud draws on the effect layer: the water's reflection leaves it out, and the camera's
	// clearance never takes the sphere round it for a wall.
	const round = geometry.sphere({ radius: CLOUD.reach, widthSegments: 32, heightSegments: 16 });
	const drawn = options.hidden
		? []
		: [cloud, sheet].map((material) =>
				scene.createMesh({
					mesh: round,
					material,
					layers: EFFECT_LAYER,
					castShadows: false,
					receiveShadows: false,
				}),
			);
	for (const mesh of drawn) mesh.setRenderOrder(-19);
	let flat: boolean | undefined;
	/** Shows the sheet in the lowest quality tier, and the marched cloud above it. */
	const choose = (lowest: boolean): void => {
		if (flat === lowest) return;
		flat = lowest;
		drawn[0]?.setVisible(!lowest);
		drawn[1]?.setVisible(lowest);
	};
	choose(ctx.quality.governor.lowest);
	kept?.fit(STEPS[preset], size);
	const seabed = materials.shader({
		wgsl: floorWgsl,
		fog: false,
		alphaMode: 'mask',
		uniforms: { tone, warm, rest, shafts: options.shafts ?? STAGE.volumetric?.distance ?? 0 },
	});
	const floor = scene.createMesh({
		mesh: geometry.circle({ radius: FLOOR.radius, segments: 48 }),
		material: seabed,
		position: [0, CLOUD.top - FLOOR.under, 0],
		layers: EFFECT_LAYER,
		castShadows: false,
		receiveShadows: false,
	});
	floor.setRotation(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
	const dome = materials.shader({
		wgsl: domeWgsl,
		fog: false,
		alphaMode: 'blend',
		depthWrite: false,
		doubleSided: true,
		forceSinglePass: true,
		uniforms: {
			tone,
			toward,
			warm,
			rest,
			twilight: 0,
			clear: 0,
			top: CLOUD.top,
			reach: CLOUD.reach,
			bright: 0,
			glow: 0,
			sunk: 0,
			dim: 1,
		},
	});
	scene
		.createMesh({
			mesh: geometry.sphere({ radius: CLOUD.dome, widthSegments: 48, heightSegments: 24 }),
			material: dome,
			castShadows: false,
			receiveShadows: false,
		})
		.setRenderOrder(-20);
	// The marched cloud's own material stands first, and a change of the preset may change it.
	const shaded = [cloud, sheet, seabed, dome];
	/** How much of the picture is outdoors, from 0 to 1. */
	let outdoors = 1;
	/** Gives the materials the cloud's light, from the air and the main light. */
	const shine = (): void => {
		cloudLight(air, sun, TINT, dusk.share * outdoors, light);
		cloud.setUniform('lit', light.lit);
		sheet.setUniform('lit', light.lit);
		dome.setUniform('bright', luminanceOf(air));
		for (let m = 0; m < shaded.length; m++) {
			const material = shaded[m] as typeof cloud;
			material.setUniform('tone', tone);
			material.setUniform('warm', warm);
		}
	};
	return {
		update(nextAir, main, sunToward) {
			twilight(sunToward[1], dusk);
			sunGlow(sunToward[1], glow);
			seaAir(nextAir, dusk, outdoors, air);
			for (let c = 0; c < 3; c++) {
				toward[c] = main.toward[c] as number;
				sun[c] = main.color[c] as number;
			}
			shine();
			const flat = Math.hypot(sunToward[0], sunToward[2]) || 1;
			rest[0] = sunToward[0] / flat;
			rest[1] = sunToward[2] / flat;
			// The clouds hold the warm light longer than the sky's glow over the sun's place.
			rest[2] = REST_SHARE * outdoors * (1 - (1 - glow.share) ** 2);
			for (let m = 0; m < shaded.length; m++) (shaded[m] as typeof cloud).setUniform('rest', rest);
			cloud.setUniform('toward', toward);
			sheet.setUniform('toward', toward);
			dome.setUniform('toward', toward);
			dome.setUniform('twilight', dusk.share * outdoors);
			dome.setUniform('glow', glow.share * outdoors);
			dome.setUniform('sunk', glow.sunk);
			dome.setUniform('dim', dusk.dim);
		},
		setClear(share) {
			dome.setUniform('clear', share);
		},
		setOutdoors(share) {
			outdoors = share;
		},
		fit(next) {
			preset = next;
			if ((kept !== undefined) !== (keeps && TURNS[next] > 1)) {
				// A material keeps its maps, so the sea's pass takes the material that reads it along: both
				// come with High and go with it, and the pass's memory with them.
				const [oldSea, oldCloud] = [kept, cloud];
				kept = keepAt(next);
				cloud = march(kept);
				shaded[0] = cloud;
				drawn[0]?.setMaterial(cloud);
				oldCloud.destroy();
				oldSea?.remove();
			}
			cloud.setUniform('steps', STEPS[next]);
			kept?.fit(STEPS[next], size);
			const wanted = MAP_SIZE[next];
			if (wanted === size) return;
			size = wanted;
			// A texture of another size takes its texels from an image, which comes a little later;
			// the cloud reads the map by its new size once the image is there.
			const data = billowsAt(wanted);
			const image = new ImageData(new Uint8ClampedArray(data.buffer), wanted, wanted);
			void createImageBitmap(image, {
				premultiplyAlpha: 'none',
				colorSpaceConversion: 'none',
			}).then((bitmap) => {
				if (size !== wanted) {
					bitmap.close();
					return;
				}
				billows.update(bitmap);
				cloud.setUniform('texels', wanted);
				sheet.setUniform('texels', wanted);
				kept?.fit(STEPS[preset], wanted);
			});
		},
		step(camera) {
			const { lowest } = ctx.quality.governor;
			choose(lowest);
			const clock = options.clock ?? ctx.time.now;
			if (!kept) return;
			const { height, pixelRatio } = ctx.engine.viewport;
			const tall = height * pixelRatio;
			cloud.setUniform('kept', kept.step(camera, toward, light.lit, clock, !lowest, tall));
		},
	};
}
