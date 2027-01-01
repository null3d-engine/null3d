// The scanned surfaces that the island's town shares: plaster, rubble, roof tiles, cobbles, asphalt,
// limestone, painted and bare boards, flagstones, soil and cliff. Three texture arrays hold them, one
// layer each: a color, the normal, and the roughness with the occlusion. The rubble holds its height
// in place of the roughness, and its stones stand out of their joints for an eye that comes close. One
// shader draws them all, so every wall, roof and street of the town shares its textures.
//
// The scans keep their own detail, while the mesh's vertex colors and each copy's color set the
// tone, so the same plaster serves a white house and an ochre one.
import type { LoadTextureOptions, Material, SketchContext, Texture } from '@null3d/engine';
import type { GroundPicture } from '@null3d/engine/ground';
import { sampleUrl } from '../../lib/samples';

/** The arrays of the town's scanned surfaces, which a plain tier start never loads. */
interface TownScansShared {
	/** Whether stones stand out of their joints, which the quality setting for relief decides. */
	readonly deep: boolean;
	/** The ground that the walls stand in, for the surfaces whose foot blends into it. */
	readonly ground?: GroundPicture;
}

/** The town's scanned surfaces: the three arrays and the ground picture. */
export interface FullTownScans extends TownScansShared {
	/**
	 * False: the full scan shader draws the town's surfaces, with the arrays. True marks a plain
	 * tier start, which loads none of them.
	 */
	readonly plain: false;
	readonly color: Texture;
	readonly normal: Texture;
	readonly rough: Texture;
}

/**
 * The town's surfaces as a page that starts in the lowest quality tier draws them: with the
 * engine's plain lit material, and no scan arrays or ground picture loaded.
 */
export interface PlainTownScans extends TownScansShared {
	readonly plain: true;
}

/** The town's scanned surfaces, full or plain. */
export type TownScans = FullTownScans | PlainTownScans;

/** The files of the arrays. */
export const SCAN_FILES = [
	sampleUrl('sources/materials/island-town/town-color.ktx2'),
	sampleUrl('sources/materials/island-town/town-normal.ktx2'),
	sampleUrl('sources/materials/island-town/town-rough.ktx2'),
] as const;

/** The shader's bits for what else a surface shows. */
const SCATTER = 1;
const CUT = 2;
const TIDE = 4;
const DUST_FREE = 8;
const DEEP = 16;
/** The place over those bits where the number of boards starts. */
const BOARDS = 32;

/** Loads the town's scanned surfaces. */
export async function loadTownScans(
	{ assets, quality }: Pick<SketchContext, 'assets' | 'quality'>,
	load?: Pick<LoadTextureOptions, 'group'>,
): Promise<TownScans> {
	// A page that starts in the lowest quality tier draws the town's surfaces with the engine's plain
	// lit material, so it loads none of the arrays.
	if (quality.governor.lowest) return { deep: quality.settings.parallax, plain: true };
	// An array of layers arrives whole, so it takes the load's group and not its reduced first map.
	const tiled = { group: load?.group, wrap: 'repeat', anisotropy: 8 } as const;
	const [color, normal, rough] = await Promise.all([
		assets.loadTexture(SCAN_FILES[0], tiled),
		assets.loadTexture(SCAN_FILES[1], tiled),
		assets.loadTexture(SCAN_FILES[2], tiled),
	]);
	return { color, normal, rough, deep: quality.settings.parallax, plain: false };
}

/**
 * Each surface: its layer in the arrays, the meters that one repeat covers, and the scan's mean
 * linear color, which turns the scan into a share about one.
 */
export const SCANS = {
	plaster: { layer: 0, tile: 2, mean: [0.68, 0.651, 0.629] },
	rubble: { layer: 1, tile: 2, mean: [0.376, 0.243, 0.136] },
	tile: { layer: 2, tile: 2.5, mean: [0.311, 0.086, 0.026] },
	cobble: { layer: 3, tile: 1.8, mean: [0.447, 0.346, 0.227] },
	asphalt: { layer: 4, tile: 3, mean: [0.107, 0.106, 0.093] },
	// The town's stone has the stucco's fine pits, closer together.
	limestone: { layer: 0, tile: 1.2, mean: [0.68, 0.651, 0.629] },
	paint: { layer: 5, tile: 1.6, mean: [0.221, 0.195, 0.14] },
	boards: { layer: 6, tile: 2, mean: [0.082, 0.058, 0.044] },
	flags: { layer: 7, tile: 2.12, mean: [0.312, 0.222, 0.15] },
	soil: { layer: 8, tile: 2, mean: [0.29, 0.246, 0.118] },
	cliff: { layer: 9, tile: 5.75, mean: [0.344, 0.219, 0.116] },
} as const;

/** The name of one of the town's scanned surfaces. */
export type ScanName = keyof typeof SCANS;

const TOWN_SURFACE = /* wgsl */ `
#import examples::map_frame::{map_frame}
#import null3d::mesh::{to_sun}
#import null3d::noise::{value2, value3, random2}
#import null3d::relief::{
    relief_at, relief_light, relief_shadow_at, relief_shadow_start, relief_shadow_step, relief_start,
    relief_step, relief_uv,
}
#import null3d::ground::{
    ground_away, ground_beside, ground_distance, ground_fold, ground_height, ground_known,
    ground_normal, ground_place, ground_reach, ground_share, ground_sides, ground_strongest,
    ground_tint, ground_turn, ground_weights,
}

struct Uniforms {
    // The scan's layer, and the repeats that a meter holds.
    layer: f32,
    repeats: f32,
    // The meters that one unit of the mesh's texture coordinates covers up a wall, whose zero is the
    // wall's foot, and 0 for a mesh whose coordinates say nothing of its height.
    foot: f32,
    // How stained the wall is, from 0 to 1.
    stains: f32,
    // The scan's mean color.
    mean: vec3f,
    // How deep the relief reads, with 1 for the scan's own.
    relief: f32,
    // The heights of the wall's ledges, in meters over its foot, from which the rain's streaks run.
    // A height of 0 is no ledge.
    ledges: vec4f,
    // How far the tone wanders over meters, from 0 to 1.
    drift: f32,
    // How much of the scan's own hue shows, from 0 for its light and dark alone to 1.
    hue: f32,
    // How much plaster has come off the wall's rubble, from 0 to 1.
    bare: f32,
    // 1 lays the scan by the mesh's own texture coordinates, for a curved surface.
    unwrapped: f32,
    // How far the edge of a road breaks up, with 1 for an old one. The mesh's first texture
    // coordinate is then the way in from the edge, in meters.
    crumble: f32,
    // How far loose grains scatter over the edge of a crumbled sheet, in meters.
    loose: f32,
    // The meters across a stone of the gravel that lies on a path, or 0 for a surface without any.
    stones: f32,
    // The height of a course of cut blocks, in meters, whose joints the shader draws, or 0.
    courses: f32,
    // What else the surface shows, one kind to a bit, and over those bits how many boards one repeat
    // of the scan holds, for small parts that show no gaps, or 0.
    kinds: f32,
    // How high the ground's own maps climb the wall's foot, in meters, or 0.
    climb: f32,
    // The height that the ground's picture counts from, and the pictures that a meter holds.
    groundBase: f32,
    groundScale: f32,
    // Where the picture starts.
    groundPlace: vec2f,
}

/// Breaks the scan's repeat: areas of the wall take the scan at places of their own.
const SCATTER: u32 = 1u;
/// Cut stone, which shows its own pores, tool marks, clouds of tone and lichen.
const CUT: u32 = 2u;
/// A wall that stands in the sea, with the dark band of the waves and weed at its foot.
const TIDE: u32 = 4u;
/// An edge that no road dust lies on, such as a garden path's gravel.
const DUST_FREE: u32 = 8u;
/// Stones that stand out of their joints, for an eye that comes close.
const DEEP: u32 = 16u;

/// The distances from the eye over which the depth fades out, in meters.
const DEEP_NEAR: f32 = 9.0;
const DEEP_FAR: f32 = 16.0;
/// How squarely the eye must look at a surface for its depth to begin and to show in full, as the
/// cosine from straight on.
const FLAT: f32 = 0.1;
const STEEP: f32 = 0.4;

var scanColor: texture_2d_array<f32>;
var scanNormal: texture_2d_array<f32>;
var scanRough: texture_2d_array<f32>;
var groundHeights: texture_2d_array<f32>;
var groundTints: texture_2d<f32>;
var groundColors: texture_2d_array<f32>;

/// The meters that one repeat of each of the ground's layers covers.
const GROUND_TILES: vec4f = vec4f(3.0, 3.5, 5.5, 5.6);

fn is(kind: u32) -> bool {
    return (u32(material.kinds + 0.5) & kind) != 0u;
}

/// How many boards one repeat of the scan holds, or 0 for a surface that shows it whole.
fn boards() -> f32 {
    return floor((material.kinds + 0.5) / 32.0);
}

/// The rubble that shows where plaster has come off, with its repeats and its mean color.
const RUBBLE: i32 = 1;
const PLASTER: i32 = 0;
/// The paving's stones. Some squares of one repeat hold one gray stone, whose red is near its blue. It
/// stays gray here and there and else takes the sand of the rest, so the strays keep to no pattern.
const SETTS: i32 = 3;
const SETT_SQUARES: f32 = 4.0;
const SETT_STRAYS: f32 = 0.3;
const SETT_WARM: vec3f = vec3f(1.42, 1.2, 0.9);
const RUBBLE_REPEATS: f32 = 0.5;
/// How rough its stones are, and how far its joints lie under them, in meters.
const RUBBLE_ROUGH: f32 = 0.86;
const RUBBLE_DEEP: f32 = 0.05;
const RUBBLE_MEAN: vec3f = vec3f(0.376, 0.243, 0.136);
/// The fresh lime where the plaster broke.
const PLASTER_BREAK: vec3f = vec3f(0.62, 0.58, 0.5);
/// The dust that lies on a road's edge, beside soil and beside the town's pale sand.
const ROAD_DUST: vec3f = vec3f(0.23, 0.195, 0.145);
const ROAD_SAND: vec3f = vec3f(0.4, 0.335, 0.235);
/// The size of the gravel along an asphalt's edge, in meters.
const ROAD_GRAVEL: f32 = 0.02;
/// The warm limestone that the bare rubble is made of.
const BARE_STONE: vec3f = vec3f(0.42, 0.34, 0.24);

/// The share of a board's width between its gaps, and the number of a board with little damage.
const PLANK_SHARE: f32 = 0.7;
const PLANK_CLEAN: f32 = 10.0;
/// Where that board's smooth length starts, and how long it is, as shares of the scan.
const PLANK_START: f32 = 0.03;
const PLANK_LENGTH: f32 = 0.58;

/// How far the plaster at a place has come off, over any wall's own threshold: more of it low down.
/// High up, only the middle of a wide patch comes off, so no small hole reads as a stain from afar.
fn plasterGone(p: vec3f, height: f32) -> f32 {
    return value3(p * 0.6 + 31.0) + 0.1 * (value3(p * 3.1) - 0.5) + 0.03 * (value3(p * 13.0) - 0.5)
        - 0.14 * smoothstep(1.8, 3.2, height) + 0.22 * (1.0 - smoothstep(0.0, 1.6, height));
}

/// How broad the pieces are in which plaster breaks, in meters.
const CHIP: f32 = 0.06;

/// The middle of the piece of plaster that grows from a cell, in cells.
fn chipMiddle(cell: vec2f) -> vec2f {
    return cell + 0.12 + 0.76 * vec2f(random2(cell + 0.5), random2(cell.yx + 23.5));
}

/// Whether a piece of plaster is gone, above 0, or still holds: all of it by the height at its middle.
fn chipGone(p: vec3f, u: vec2f, along: vec3f, height: f32, holds: f32, cell: vec2f) -> f32 {
    let away = chipMiddle(cell) * CHIP - u;
    let there = plasterGone(p + along * away.x + vec3f(0.0, away.y, 0.0), height + away.y);
    return there - holds + 0.05 * (random2(cell + 71.5) - 0.5);
}

/// The broken plaster at a place of a wall. x is how far the edge of the hole is, in meters, above 0
/// inside it. y is how far the next crack between two pieces that hold is, and zw the way to the hole.
fn plasterChip(p: vec3f, u: vec2f, along: vec3f, height: f32, holds: f32) -> vec4f {
    // The pieces' straight sides are a little rough.
    let w = u / CHIP + 0.1 * (vec2f(value2(u * 60.0), value2(u * 60.0 + 9.0)) - 0.5);
    let home = floor(w);
    var mine = home;
    var least = 1e3;
    for (var k = 0; k < 9; k++) {
        let cell = home + vec2f(f32(k % 3) - 1.0, f32(k / 3) - 1.0);
        let off = chipMiddle(cell) - w;
        let far = dot(off, off);
        if (far < least) {
            least = far;
            mine = cell;
        }
    }
    let middle = chipMiddle(mine);
    let lost = chipGone(p, u, along, height, holds, mine) > 0.0;
    var edge = 1.0;
    var crack = 1.0;
    var way = vec2f(0.0);
    for (var k = 0; k < 25; k++) {
        let cell = mine + vec2f(f32(k % 5) - 2.0, f32(k / 5) - 2.0);
        if (k == 12) {
            continue;
        }
        let other = chipMiddle(cell);
        let toward = normalize(other - middle);
        let border = dot(0.5 * (other + middle) - w, toward);
        if (border >= max(edge, crack) || border > 0.7) {
            continue;
        }
        if ((chipGone(p, u, along, height, holds, cell) > 0.0) != lost) {
            if (border < edge) {
                edge = border;
                way = toward;
            }
        } else if (random2(cell + mine) > 0.45) {
            crack = min(crack, border);
        }
    }
    return vec4f(select(-edge, edge, lost) * CHIP, crack * CHIP, way);
}

/// How many times longer than high a cut block is.
const BLOCK_LONG: f32 = 1.7;

/// How near two places lie that tell which way a stone's grain leans, in meters.
const GRAIN_STEP: f32 = 0.0022;

/// The height of a cut stone's face: the dents of the mason's tool, and fine pores.
fn stoneGrain(p: vec3f) -> f32 {
    // The pores are flat, as the beds in which the stone grew are.
    let q = p * vec3f(1.0, 1.7, 1.0);
    return 0.45 * value3(q * 64.0) + 0.35 * value3(q.zxy * 150.0) + 0.2 * value3(q.yzx * 23.0);
}

/// The stone that lies over a place of a bed of gravel, in steps of one stone: the way from its
/// middle in xy, with 1 at its rim, its own number from 0 to 1 in z, and in w how far the place lies
/// from the middle, which is 1 or more where no stone lies. The value cover is the share of the stones that lie.
fn gravelStone(p: vec2f, cover: f32) -> vec4f {
    var found = vec4f(0.0, 0.0, 0.0, 9.0);
    let cell = floor(p);
    for (var k = 0; k < 9; k++) {
        // The numbers start far from 0, so a cell on either side of an axis holds one place.
        let one = cell + vec2f(f32(k % 3), f32(k / 3)) + 4095.0;
        let own = random2(one);
        if (random2(one + 0.25) > cover) {
            continue;
        }
        let middle = one - 4096.0 + 0.5 + 0.7 * (vec2f(own, random2(one.yx + 0.5)) - 0.5);
        let way = (p - middle) / vec2f(0.42 + 0.28 * random2(one + 0.75), 0.38 + 0.24 * own);
        let away = length(way);
        if (away < found.w) {
            found = vec4f(way, own, away);
        }
    }
    return found;
}

/// The stones at a place as gravelStone gives them, with a few larger ones on the small ones.
fn strewn(ground: vec2f, size: f32, cover: f32, large: f32) -> vec4f {
    let big = gravelStone(ground.yx / (size * 2.3) + 7.0, large);
    if (big.w < 1.0) {
        return vec4f(big.y, big.x, big.zw);
    }
    return gravelStone(ground / size, cover);
}

/// How far a place lies from a crumb's middle, as a share of its size: broken faces cut its round
/// outline, and most crumbs are smaller than their cell lets them be.
fn crumb(stone: vec4f) -> f32 {
    let turn = 6.283 * fract(stone.z * 5.17);
    let a = vec2f(cos(turn), sin(turn));
    let b = vec2f(a.x * -0.31 - a.y * 0.95, a.y * -0.31 + a.x * 0.95);
    let faces = max(max(dot(stone.xy, a), dot(stone.xy, b)), dot(stone.xy, -0.75 * (a + b)));
    let small = fract(stone.z * 23.3);
    return max(stone.w, 1.45 * faces) * (1.0 + 1.9 * small * small);
}

/// A stone's own color, as a share of its bed's.
fn pebble(stone: vec4f) -> vec3f {
    return mix(0.72, 1.5, stone.z) * mix(vec3f(1.06, 1.0, 0.9), vec3f(0.95, 1.0, 1.06), fract(stone.z * 7.31));
}

/// The roughness and the occlusion of a layer, from what its third map gives. The rubble's holds the
/// height of its stones where the others hold their roughness, since it is about as rough all over.
fn coarseness(layer: i32, read: vec2f) -> vec2f {
    return vec2f(select(read.x, RUBBLE_ROUGH, layer == RUBBLE), read.y);
}

/// The place on the rubble's scan where the eye's ray meets its stones, and in z how much sunlight
/// reaches it past the stones around it. The value share scales how far the joints lie under them.
fn sunk(input: SurfaceInput, at: vec2f, dx: vec2f, dy: vec2f, n: vec3f, dp1: vec3f, dp2: vec3f, share: f32) -> vec3f {
    // Seen flat along the surface, a ray crosses several joints between two reads, so the depth goes.
    let steep = smoothstep(FLAT, STEEP, abs(dot(n, input.viewDirection)));
    let depth = RUBBLE_DEEP * share * steep * (1.0 - smoothstep(DEEP_NEAR, DEEP_FAR, length(input.relativePosition)));
    if (depth <= 0.0) {
        return vec3f(at, 1.0);
    }
    var ray = relief_start(at, dx, dy, n, input.viewDirection, dp1, dp2, depth);
    while (ray.steps > 0u) {
        relief_step(&ray, textureSampleGrad(scanRough, scanRoughSampler, relief_at(ray), RUBBLE, dx, dy).g);
    }
    var beam = relief_shadow_start(ray, to_sun());
    while (beam.steps > 0u) {
        relief_shadow_step(&beam, textureSampleGrad(scanRough, scanRoughSampler, relief_shadow_at(beam), RUBBLE, dx, dy).g);
    }
    return vec3f(relief_uv(ray), relief_light(beam));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    let tone = s.baseColor;

    // A flat face lies in its own frame: level along it, and straight up its slope. A course of
    // stones then stays level and a roof's tiles run down it, whichever way the house stands.
    let level = abs(n.y) > 0.98 || material.crumble > 0.0;
    let along = select(normalize(vec3f(n.z, 0.0, -n.x) + vec3f(1e-6, 0.0, 0.0)), vec3f(1.0, 0.0, 0.0), level);
    let up = select(cross(n, along), vec3f(0.0, 0.0, -1.0), level);
    var place = vec2f(dot(p, along), -dot(p, up)) * material.repeats;
    var right = along;
    var top = up;
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    if (material.unwrapped > 0.5) {
        place = input.uv * material.unwrapped * material.repeats;
    }
    let dx = dpdx(place);
    let dy = dpdy(place);
    // The number of the area that a place lies in, whose whole part names the area's own shift.
    let area = 9.0 * (0.7 * value3(p * 0.37 + 5.0) + 0.3 * value3(p * 1.3 + 41.0));
    if (is(SCATTER)) {
        place += sin(vec2f(3.7, 7.3) * floor(area)) * 5.0;
    }
    if (boards() > 0.5) {
        // Small painted parts take the smooth middle of one board, back and forth, so no gap between
        // the scan's boards crosses a slat, and no scratch shows as a carving with its mirror image.
        let wide = PLANK_SHARE / boards();
        place.x = (PLANK_CLEAN + 0.5 * (1.0 - PLANK_SHARE)) / boards() + wide * abs(fract(place.x / (2.0 * wide)) * 2.0 - 1.0);
        place.y = PLANK_START + PLANK_LENGTH * abs(fract(place.y / (2.0 * PLANK_LENGTH)) * 2.0 - 1.0);
    }
    if (material.unwrapped > 0.5) {
        let laid = map_frame(n, input.frontFacing, dp1, dp2, dx, dy);
        right = laid.u;
        // An image's rows run down, and its normals' green points up it.
        top = -laid.v;
    }

    let layer = i32(material.layer + 0.5);
    var sunlight = 1.0;
    var texel = textureSampleGrad(scanColor, scanColorSampler, place, layer, dx, dy);
    var next = place;
    var other = texel;
    var change = 0.0;
    if (is(SCATTER) && fract(area) > 0.55) {
        // Toward the next area the wall changes to that area's shift. The brighter stone of the two
        // stays longer, so the change runs along stones and leaves no blurred band.
        next += (sin(vec2f(3.7, 7.3) * (floor(area) + 1.0)) - sin(vec2f(3.7, 7.3) * floor(area))) * 5.0;
        other = textureSampleGrad(scanColor, scanColorSampler, next, layer, dx, dy);
        let taller = dot(other.rgb - texel.rgb, vec3f(0.6)) / material.mean.x;
        let over = (fract(area) - 0.55) / 0.45;
        let stones = smoothstep(0.42, 0.58, 0.15 + 0.7 * over + 0.3 * taller);
        change = mix(stones * smoothstep(0.0, 0.2, over), 1.0, smoothstep(0.8, 1.0, over));
    }
    if (is(DEEP)) {
        // The ray meets the stones of the shift that shows. Where one shift gives way to the other the
        // wall is flat, since a stone of the one would throw its shade on a stone of the other. The
        // depth comes back slowly, or the stones there would stretch.
        let settled = smoothstep(0.08, 0.45, abs(fract(area - 0.275) - 0.5));
        let shown = select(place, next, change > 0.5);
        let met = sunk(input, shown, dx, dy, n, dp1, dp2, settled);
        sunlight = met.z;
        place += met.xy - shown;
        next += met.xy - shown;
        texel = textureSampleGrad(scanColor, scanColorSampler, place, layer, dx, dy);
        other = textureSampleGrad(scanColor, scanColorSampler, next, layer, dx, dy);
    }
    // The normal's first part lies in the color planes and its second in alpha, and so do the
    // roughness and the occlusion.
    var lie = textureSampleGrad(scanNormal, scanNormalSampler, place, layer, dx, dy).ga;
    var rough = textureSampleGrad(scanRough, scanRoughSampler, place, layer, dx, dy).ga;
    if (change > 0.0) {
        texel = mix(texel, other, change);
        lie = mix(lie, textureSampleGrad(scanNormal, scanNormalSampler, next, layer, dx, dy).ga, change);
        rough = mix(rough, textureSampleGrad(scanRough, scanRoughSampler, next, layer, dx, dy).ga, change);
    }
    rough = coarseness(layer, rough);
    if (layer == SETTS && random2(floor(place * SETT_SQUARES)) > SETT_STRAYS) {
        let gray = 1.0 - smoothstep(1.46, 1.62, texel.r / max(texel.b, 0.001));
        texel = vec4f(texel.rgb * mix(vec3f(1.0), SETT_WARM, gray), texel.a);
    }
    var share = texel.rgb / material.mean;
    if (layer == PLASTER) {
        // The scan's grains are pink and brown, which reads as noise on a painted wall.
        share = mix(vec3f(1.0), share, 0.3);
    }
    var color = tone * mix(vec3f(dot(share, vec3f(0.3, 0.59, 0.11))), share, material.hue);
    var roughness = s.roughness * rough.x;
    var occlusion = rough.y;
    var bent = (lie * 2.0 - 1.0) * material.relief;

    // The tone wanders over meters, so no wall and no street is one flat color.
    let broad = value3(p * 0.23);
    let middle = value3(p * 0.9 + 11.0);
    color *= 1.0 + material.drift * (0.6 * (broad - 0.5) + 0.4 * (middle - 0.5));

    if (material.crumble > 0.0) {
        // Stones break off an old road's edge in large bites and small ones, and dust and grit from
        // the shoulder lie over the rest of it.
        let ground = p.xz;
        let bite = 0.42 * value2(ground * 0.9) + 0.2 * value2(ground * 3.7 + 5.0) + 0.09 * value2(ground * 15.0);
        let inside = input.uv.x - (bite - 0.12) * material.crumble;
        let grain = 0.6 * value2(ground * 31.0) + 0.4 * value2(ground * 83.0);
        s.alpha = clamp(0.5 + (inside - material.loose * (grain - 0.25)) * 28.0, 0.0, 1.0);
        let pixel = sqrt(length(dp1) * length(dp2));
        if (!is(DUST_FREE)) {
            // Tires leave their rubber in two bands of each lane, which wander a little and wear off in places.
            let lane = input.uv.x + 0.3 * (value2(ground * 0.3) - 0.5);
            let worn = exp(-pow((lane - 0.8) / 0.3, 2.0)) + exp(-pow((lane - 2.25) / 0.3, 2.0));
            color *= 1.0 - 0.36 * worn * (0.4 + 0.6 * value2(ground * 0.8 + 13.0));
            // Wheels and wind carry the shoulder's sand over the edge. It lies thick at the edge itself
            // and thins out in drifts, first from the tops of the asphalt's stones.
            let sand = mix(ROAD_DUST, ROAD_SAND, input.uv.y) * (0.78 + 0.44 * grain);
            let blown = 1.0 - inside / (0.3 + 0.9 * value2(ground * 0.6 + 31.0) + 0.4 * value2(ground * 2.7));
            let shown = 0.35 * (grain - 0.5) - 0.3 * (dot(share, vec3f(0.333)) - 1.0);
            let lain = smoothstep(0.25, 0.75, blown + shown);
            color = mix(color, sand, 0.92 * lain);
            bent *= 1.0 - 0.6 * lain;
            occlusion = mix(occlusion, 1.0, 0.6 * lain);
            // Crumbs of the asphalt and small stones lie on both sides of the edge, thickest along it.
            let near = 1.0 - smoothstep(0.2, 0.7, pixel / ROAD_GRAVEL);
            let along = (1.0 - smoothstep(0.0, select(0.7, 0.2, inside < 0.0), abs(inside))) * smoothstep(0.35, 0.8, 0.6 * value2(ground * 1.3 + 57.0) + 0.4 * value2(ground * 6.1));
            if (near * along > 0.0) {
                let stone = strewn(ground, ROAD_GRAVEL, 0.8 * along, 0.2 * along);
                let lies = near * (1.0 - smoothstep(0.88, 1.0, crumb(stone)));
                // One stone in three is a crumb of the asphalt itself.
                let kind = select(sand, tone, fract(stone.z * 13.7) < 0.33);
                color = mix(color, kind * pebble(stone), lies);
                bent = mix(bent, vec2f(stone.x, -stone.y) * 0.55, lies);
                s.alpha = max(s.alpha, lies);
            }
        }
        if (material.stones > 0.0) {
            // The gravel thins out over its edge: the bed ends first, in a ragged line, and past it
            // fewer and fewer single stones lie in the grass.
            let cover = clamp(inside / max(material.loose, 0.01) + 0.1, 0.0, 1.0);
            let bed = smoothstep(0.5, 0.62, cover + 0.3 * (grain - 0.5));
            let near = 1.0 - smoothstep(0.2, 0.7, pixel / material.stones);
            if (near > 0.0) {
                let stone = strewn(ground, material.stones, cover, 0.2 * cover);
                let lies = 1.0 - smoothstep(0.88, 1.0, stone.w);
                // The soil between the stones is darker, and less of the sky reaches it.
                color *= mix(vec3f(1.0), mix(vec3f(0.5, 0.47, 0.42), pebble(stone), lies), near);
                occlusion *= mix(1.0, mix(0.55, 1.0, lies), near);
                bent = mix(bent, vec2f(stone.x, -stone.y) * 0.55 * lies, near * lies);
                s.alpha = mix(s.alpha, max(bed, lies), near);
            }
        }
    }

    if (material.foot > 0.0 && abs(n.y) < 0.5) {
        let height = (1.0 - input.uv.y) * material.foot;
        let side = dot(p, along);
        // Splashes and damp stain the wall's foot, higher in some places than in others.
        let reach = 0.35 + 0.75 * value2(vec2f(side * 0.55, p.y * 0.2)) + 0.25 * value2(vec2f(side * 3.1, p.y * 2.0));
        let damp = 1.0 - smoothstep(0.1 * reach, reach, height);
        color *= mix(vec3f(1.0), vec3f(0.66, 0.59, 0.48), damp * material.stains);
        // Rain runs off each ledge and drags its dust down the wall. Every thread has a length, a
        // width and a strength of its own, and wanders a little as it falls.
        var drop = 1e3;
        for (var k = 0; k < 4; k++) {
            let below = material.ledges[k] - height;
            drop = select(drop, min(drop, below), below > 0.0 && material.ledges[k] > 0.0);
        }
        if (drop < 6.0) {
            let lane = side + 0.05 * (value2(vec2f(side * 2.0, height * 1.7)) - 0.5);
            let broad = value2(vec2f(lane * 1.3 + 9.0, 3.0));
            let fine = 0.3 * value2(vec2f(lane * 6.1, 1.0)) + 0.4 * value2(vec2f(lane * 21.0, 7.0)) + 0.3 * value2(vec2f(lane * 57.0, 13.0));
            let length = 0.25 + 3.6 * broad * broad * (0.35 + fine);
            let fade = 1.0 - smoothstep(0.0, length, drop);
            let streak = fade * smoothstep(0.42, 0.78, fine + 0.22 * (broad - 0.5)) * (0.35 + 0.65 * broad);
            color *= mix(vec3f(1.0), vec3f(0.5, 0.46, 0.39), streak * material.stains);
            // A line of soot and lichen gathers in the shelter right under the ledge.
            let shelter = (1.0 - smoothstep(0.0, 0.1 + 0.16 * fine, drop));
            color *= mix(vec3f(1.0), vec3f(0.6, 0.57, 0.5), shelter * 0.7 * material.stains);
        }
        // The lime itself weathers unevenly over a hand's breadth and over a meter.
        // The place wanders first, so the noise's own square cells never show.
        let bend = vec3f(value3(p * 5.1 + 3.0), value3(p * 5.1 + 29.0), value3(p * 5.1 + 61.0)) - 0.5;
        let q = p + 0.32 * bend;
        let lime = value3(q * 2.3 + 17.0) * 0.5 + value3(q.zxy * 6.1) * 0.3 + value3(q.yzx * 14.3) * 0.2;
        color *= 1.0 - 0.16 * material.stains * smoothstep(0.35, 0.8, lime);
        // Plaster comes off in patches and shows the rubble.
        var gone = -1.0;
        if (material.bare > 0.0) {
            gone = plasterGone(p, height) - (1.0 - material.bare);
        }
        if (gone > -0.09) {
            let u = vec2f(side, p.y);
            let pixel = max(length(dp1), length(dp2));
            let chip = plasterChip(p, u, along, height, 1.0 - material.bare);
            // Farther off, where a chip is smaller than a pixel, the smooth patch stands for the chips.
            let fine = 1.0 - smoothstep(0.35, 0.9, pixel / CHIP);
            let blur = max(pixel, 0.0004) * 0.7;
            let open = mix(smoothstep(-0.006, 0.006, gone), smoothstep(-blur, blur, chip.x), fine);
            if (open > 0.0) {
                let uv = vec2f(side, -p.y) * RUBBLE_REPEATS;
                let step1 = dx / material.repeats * RUBBLE_REPEATS;
                let step2 = dy / material.repeats * RUBBLE_REPEATS;
                let stone = textureSampleGrad(scanColor, scanColorSampler, uv, RUBBLE, step1, step2);
                let cut = textureSampleGrad(scanNormal, scanNormalSampler, uv, RUBBLE, step1, step2).ga;
                let coarse = coarseness(RUBBLE, textureSampleGrad(scanRough, scanRoughSampler, uv, RUBBLE, step1, step2).ga);
                color = mix(color, BARE_STONE * stone.rgb / RUBBLE_MEAN, open);
                roughness = mix(roughness, coarse.x, open);
                // The stone lies in a narrow shade behind the plaster's edge.
                occlusion = mix(occlusion, coarse.y * mix(1.0, mix(0.45, 1.0, smoothstep(0.0, 0.03, chip.x)), fine), open);
                bent = mix(bent, cut * 2.0 - 1.0, open);
            }
            // The broken edge crumbles to pale lime over a finger's breadth at most, and leans to the hole.
            let crumbs = 0.007 * value2(u * 130.0) + 0.006 * value2(u * 41.0);
            let rim = (1.0 - open) * (1.0 - smoothstep(crumbs * 0.6, crumbs + 0.001, -chip.x)) * fine;
            color = mix(color, PLASTER_BREAK * (0.7 + 0.4 * value2(u * 210.0)), 0.6 * rim);
            bent += 0.55 * rim * chip.zw;
            // Hairline cracks run on from the hole between chips that still hold.
            let near = smoothstep(-0.055, -0.005, gone) * (1.0 - smoothstep(0.0012, 0.004, pixel));
            let crack = (1.0 - open) * (1.0 - smoothstep(0.0004, 0.0011 + pixel, chip.y)) * near;
            color *= 1.0 - 0.42 * crack;
        }
    }

    if (is(CUT)) {
        let bend = vec3f(value3(p * 4.3 + 7.0), value3(p * 4.3 + 37.0), value3(p * 4.3 + 71.0)) - 0.5;
        let q = p + 0.3 * bend;
        // Clouds of warm and gray run through the block, with darker veins of dirt in the low parts.
        let cloud = 0.5 * value3(q * 1.9) + 0.3 * value3(q.zxy * 6.7) + 0.2 * value3(q.yzx * 19.0);
        color *= mix(vec3f(0.74, 0.71, 0.66), vec3f(1.1, 1.07, 1.03), smoothstep(0.28, 0.7, cloud));
        // The fine parts fade out before they grow smaller than a pixel.
        let pixel = max(length(dp1), length(dp2));
        let near = 1.0 - smoothstep(0.0015, 0.004, pixel);
        let lichen = smoothstep(0.6, 0.72, 0.6 * value3(q * 3.7 + 53.0) + 0.4 * value3(q.yzx * 27.0));
        color = mix(color, color * vec3f(0.6, 0.58, 0.5), 0.65 * lichen * (0.45 + 0.55 * max(n.y, 0.0)));
        if (near > 0.0) {
            let here = stoneGrain(p);
            let slope = vec2f(stoneGrain(p + right * GRAIN_STEP), stoneGrain(p + top * GRAIN_STEP)) - here;
            bent -= clamp(slope * 1.5, vec2f(-0.5), vec2f(0.5)) * near;
            // The pits gather in level bands, with dense stone between them.
            let bed = value3(vec3f(q.x * 1.7, q.y * 15.0, q.z * 1.7) + 83.0);
            let pit = smoothstep(0.36, 0.24, here) * smoothstep(0.42, 0.68, bed) * near;
            color *= 1.0 - 0.22 * pit;
            occlusion *= 1.0 - 0.2 * pit;
        }
    }

    if (material.courses > 0.0) {
        // Blocks lie in rows, each row shifted and each block with a tone of its own.
        let laid = select(vec2f(dot(p, along), -dot(p, up)), input.uv * material.unwrapped, material.unwrapped > 0.5) / vec2f(material.courses * BLOCK_LONG, material.courses);
        let line = floor(laid.y);
        let slid = laid.x + random2(vec2f(line, 3.5));
        let block = vec2f(random2(vec2f(floor(slid), line)), random2(vec2f(line, floor(slid) + 0.5)));
        let gap = min(min(fract(slid), 1.0 - fract(slid)) * BLOCK_LONG, min(fract(laid.y), 1.0 - fract(laid.y))) * material.courses;
        let pixel = max(length(dp1), length(dp2));
        let wander = 0.005 * value3(p * 23.0);
        let joint = (1.0 - smoothstep(0.004 + wander, 0.012 + wander + pixel, gap)) * (1.0 - smoothstep(0.02, 0.08, pixel))
            * (0.012 + wander) / (0.012 + wander + pixel);
        color *= (0.84 + 0.26 * block.x) * mix(vec3f(1.0), vec3f(0.97, 1.0, 1.04), block.y);
        color = mix(color, color * vec3f(0.34, 0.31, 0.27), joint);
        occlusion *= 1.0 - 0.5 * joint;
        // The blocks' edges are worn round, so light catches them.
        let worn = 1.0 - smoothstep(0.0, 0.05, gap);
        roughness = mix(roughness, 1.0, joint);
        color *= 1.0 + 0.1 * worn * (1.0 - joint);
    }
    var soaked = 0.0;
    if (is(TIDE)) {
        let side = dot(p, along);
        let height = p.y + 0.3 * (value2(vec2f(side * 0.7, 2.0)) - 0.5) + 0.16 * (value2(vec2f(side * 5.3, p.y * 3.0)) - 0.5);
        // Splashes reach high and dry in runs, the swell keeps a dark band wet, and weed grows under it.
        color *= mix(vec3f(1.0), vec3f(0.72, 0.69, 0.6), 0.8 * (1.0 - smoothstep(0.5, 1.3, height)));
        let band = 1.0 - smoothstep(0.3, 0.5, height);
        color *= mix(vec3f(1.0), vec3f(0.5, 0.5, 0.44), band);
        let weed = (1.0 - smoothstep(0.02, 0.34, height)) * (0.55 + 0.45 * value2(vec2f(side * 7.0, p.y * 11.0)));
        color = mix(color, vec3f(0.035, 0.05, 0.02), 0.85 * weed);
        // Farther down the growth is thicker and less light reaches it.
        color *= mix(vec3f(0.3, 0.46, 0.3), vec3f(1.0), smoothstep(-4.5, -0.2, p.y));
        // Under the water the stone has no film of its own to shine.
        soaked = max(soaked, 0.6 * band) * smoothstep(-0.15, 0.05, p.y);
        roughness = mix(1.0, roughness, smoothstep(-0.15, 0.05, p.y));
    }

    s.baseColor = color;
    s.roughness = mix(clamp(roughness, 0.05, 1.0), 0.18, soaked);
    s.occlusion *= occlusion;
    s.sunlight = sunlight;
    s.occlusionDirect = 1.0;
    let rise = sqrt(max(1.0 - dot(bent, bent), 0.05));
    var mapped = normalize(right * bent.x + top * bent.y + n * rise);
    if (material.climb > 0.0) {
        let at = p.xz * material.groundScale + material.groundPlace;
        let shape = textureSampleLevel(groundHeights, groundHeightsSampler, at, 0, 0.0);
        let above = p.y - ground_height(shape, material.groundBase);
        let reach = ground_reach(material.climb, n, p) * ground_known(at);
        let lie = ground_normal(shape);
        let away = ground_away(ground_distance(above, lie), reach);
        if (away < reach * 2.0) {
            // The wall's foot wears the grass and the earth that lie against it, folded up its side,
            // and takes their light and their shade.
            let tint = ground_tint(textureSampleGrad(groundTints, groundTintsSampler, at, dp1.xz * material.groundScale, dp2.xz * material.groundScale));
            let cover = textureSampleLevel(groundHeights, groundHeightsSampler, at, 1, 0.0);
            let weights = ground_strongest(ground_weights(cover));
            let sides = ground_sides(n);
            var grown = vec4f(0.0);
            var total = 0.0;
            for (var k = 0; k < 4; k++) {
                if (weights[k] <= 0.0) {
                    continue;
                }
                let scale = 1.0 / GROUND_TILES[k];
                var one = vec4f(0.0);
                for (var side = 0; side < 3; side++) {
                    if (sides[side] <= 0.0) {
                        continue;
                    }
                    let fold = ground_fold(n, side);
                    one += sides[side] * textureSampleGrad(groundColors, groundColorsSampler, ground_place(p, above, fold) * scale, k, ground_place(dp1, dp1.y, fold) * scale, ground_place(dp2, dp2.y, fold) * scale);
                }
                let blend = weights[k] * max(one.a * 2.0, 0.001);
                grown += one * blend;
                total += blend;
            }
            grown /= max(total, 1e-5);
            let part = ground_share(away, reach, grown.a, clamp(dot(share, vec3f(0.3)), 0.0, 1.0), 0.25);
            let turn = ground_turn(n, away, reach);
            s.baseColor = mix(s.baseColor, grown.rgb * tint.rgb, part);
            s.roughness = mix(s.roughness, 1.0, part);
            s.shadowOffset = ground_beside(n, above, reach, -engine_frame.sun_direction.y) * turn;
            s.lampOffset = ground_beside(n, above, reach, 1.0) * turn;
            mapped = normalize(mix(mapped, normalize(mix(n, lie, turn)), part));
        }
    }
    s.normal = mapped;
    s.diffuseNormal = mapped;
    s.ambientNormal = mapped;
    return s;
}
`;

/** How a mesh wears one of the town's scanned surfaces. */
export interface TownSurface {
	/** The color that tints the mesh's own. */
	readonly color?: string;
	/** The meters that one repeat covers. The scan's own size is the default. */
	readonly tile?: number;
	/** How deep the relief reads, with 1 for the scan's own. */
	readonly relief?: number;
	/** How far the tone wanders over meters, from 0 to 1. */
	readonly drift?: number;
	/** How much of the scan's own hue shows, from 0 for its light and dark alone to 1. */
	readonly hue?: number;
	/** The meters that one unit of the mesh's texture coordinates covers up a wall from its foot. */
	readonly foot?: number;
	/** The boards in one repeat of the scan, for small parts that take one board each. */
	readonly planks?: number;
	/** How stained the wall is, from 0 to 1. It needs `foot`. */
	readonly stains?: number;
	/** The heights of the wall's ledges over its foot, in meters, from which its streaks run. */
	readonly ledges?: readonly [number, number, number, number];
	/** How much plaster has come off the wall's rubble, from 0 to 1. It needs `foot`. */
	readonly bare?: number;
	/** The meters that one unit of the mesh's texture coordinates covers, for a curved surface. */
	readonly unwrapped?: number;
	/**
	 * How far the edge of a road breaks up, with 1 for an old one. The mesh's first texture coordinate
	 * is then the way in from the edge, in meters.
	 */
	readonly crumble?: number;
	/** How far loose grains scatter over the edge of a crumbled sheet, in meters. */
	readonly loose?: number;
	/** The meters across a stone of the gravel on a path, whose stones thin out over `loose` meters. */
	readonly stones?: number;
	/** Whether pale dust lies on that edge. It does by default. */
	readonly dust?: boolean;
	/** The height of a course of cut blocks, in meters, whose joints show. None is the default. */
	readonly courses?: number;
	/** True for a wall that stands in the sea: the waves' dark band and weed at its foot. */
	readonly tide?: boolean;
	/** True for rubble whose stones stand out of their joints, seen close by and along the wall. */
	readonly deep?: boolean;
	/** What the scan's own roughness is multiplied by. */
	readonly roughness?: number;
	/**
	 * How high the ground's own maps climb the foot of a wall that stands in open ground, in meters.
	 * None is the default, and for a page whose scans come without the ground.
	 */
	readonly climb?: number;
}

/** A material that draws one of the town's scanned surfaces. */
export function townSurface(
	{ materials }: Pick<SketchContext, 'materials'>,
	scans: TownScans,
	name: ScanName,
	{
		color,
		tile = SCANS[name].tile,
		relief = 1,
		drift = 0.25,
		hue = 1,
		foot = 0,
		stains = 0,
		bare = 0,
		ledges = [0, 0, 0, 0],
		unwrapped = 0,
		planks = 0,
		crumble = 0,
		loose = 0,
		dust = true,
		stones = 0,
		courses = 0,
		tide = false,
		deep = false,
		roughness = 1,
		climb = 0,
	}: TownSurface = {},
): Material {
	// The tier's surface keeps the mesh's colors and tint, the cut-out edge and its roughness,
	// without the scan layers and their relief.
	if (scans.plain)
		return materials.standard({
			vertexColors: true,
			roughness,
			...(color !== undefined && { color }),
			...(crumble > 0 && { alphaMode: 'mask' as const }),
		});
	const ground = climb > 0 ? scans.ground : undefined;
	return materials.shader({
		wgsl: TOWN_SURFACE,
		vertexColors: true,
		roughness,
		...(color !== undefined && { color }),
		...(crumble > 0 && { alphaMode: 'mask' as const }),
		uniforms: {
			layer: SCANS[name].layer,
			repeats: 1 / tile,
			mean: SCANS[name].mean,
			relief,
			drift,
			hue,
			foot,
			stains,
			bare,
			ledges,
			unwrapped,
			crumble,
			loose,
			stones,
			courses,
			kinds:
				(name === 'rubble' && unwrapped === 0 ? SCATTER : 0) +
				(name === 'limestone' ? CUT : 0) +
				(tide ? TIDE : 0) +
				(dust ? 0 : DUST_FREE) +
				(scans.deep && deep ? DEEP : 0) +
				BOARDS * planks,
			climb: ground ? climb : 0,
			groundBase: ground?.uniforms.groundBase ?? 0,
			// The picture is square, so one scale serves both its sides.
			groundScale: ground?.uniforms.groundArea[2] ?? 0,
			groundPlace: ground ? [ground.uniforms.groundArea[0], ground.uniforms.groundArea[1]] : [0, 0],
		},
		textures: {
			scanColor: scans.color,
			scanNormal: scans.normal,
			scanRough: scans.rough,
			...(ground && { ...ground.textures, groundColors: ground.maps.color }),
		},
	});
}

const BOAT_HULL = /* wgsl */ `
#import null3d::noise::{value3}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    // A boat rides on the sea's level, so the height over it tells the hull's waterline.
    let height = p.y;
    let upright = 1.0 - smoothstep(0.55, 0.9, abs(n.y));
    // The planks' seams run along the hull under the paint, and hold a little dirt.
    let plank = abs(fract(height / PLANK + 0.5) - 0.5) * PLANK;
    let pixel = max(length(dpdx(input.relativePosition)), length(dpdy(input.relativePosition)));
    let seam = (1.0 - smoothstep(0.0015, 0.005 + pixel, plank)) * (1.0 - smoothstep(0.012, 0.04, pixel)) * upright;
    var color = s.baseColor * (0.93 + 0.1 * value3(p * 1.7)) * (1.0 - 0.1 * seam);
    // The marks read their noise from the place itself and not along the hull, whose facing turns too
    // fast for that.
    let low = vec3f(p.x, 0.0, p.z);
    // Rust and rain run down from the deck's edge in thin streaks.
    let run = smoothstep(0.55, 0.75, 0.5 * value3(low * 5.0) + 0.5 * value3(low * 17.0 + 4.0));
    let fall = smoothstep(0.15, 0.9, height) * (0.4 + 0.6 * value3(p * 3.0));
    color = mix(color, color * vec3f(0.72, 0.6, 0.46), 0.34 * run * fall * upright);
    // The harbour's scum dries in a ragged line over the water, green where it stays wet.
    let line = height + 0.14 * (value3(low * 3.1) - 0.5) + 0.06 * (value3(p * 13.0) - 0.5);
    let scum = (1.0 - smoothstep(0.16, 0.6, line)) * upright;
    color = mix(color, vec3f(0.24, 0.19, 0.1), 0.8 * scum);
    // Drips of the same dirt reach higher in places, and weed grows in a dark band at the water.
    let drips = smoothstep(0.5, 0.75, value3(low * 9.0 + 6.0)) * (1.0 - smoothstep(0.3, 1.0, height)) * upright;
    color = mix(color, vec3f(0.28, 0.22, 0.12), 0.45 * drips);
    color = mix(color, vec3f(0.035, 0.05, 0.02), 0.92 * (1.0 - smoothstep(0.1, 0.26, line)) * upright);
    s.baseColor = color;
    s.roughness = clamp(s.roughness + 0.25 * scum + 0.12 * value3(p * 5.0), 0.05, 1.0);
    return s;
}

/// The height of a hull's planks, in meters.
const PLANK: f32 = 0.17;
`;

/** The painted hull of a working boat: seams, streaks from its deck and dirt at its waterline. */
export function boatHull({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({ wgsl: BOAT_HULL, vertexColors: true, roughness: 0.42 });
}

const WINDOW_GLASS = /* wgsl */ `
#import null3d::noise::{value2, value3}

/// The meters that a window covers, across and up, near enough to place what stands behind it.
const PANE: vec2f = vec2f(1.0, 1.6);
/// How far behind the glass the curtain hangs and the room ends, in meters.
const CURTAIN_DEPTH: f32 = 0.16;
const ROOM_DEPTH: f32 = 3.2;

/// The light of a lit room and the share of the windows that are lit.
struct Uniforms { glow: f32, lit: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let n = normalize(input.normal);
    // The whole number tells one window from the next, and the place of the house one house from the
    // next.
    let number = floor(input.uv.x);
    let house = floor(input.worldPosition.xz * 0.12);
    let own = value2(vec2f(number * 7.31 + house.x * 3.17 + 0.5, house.y * 5.71 + number * 1.93));
    let other = fract(own * 57.0 + number * 0.37);
    let at = vec2f(fract(input.uv.x), 1.0 - input.uv.y);

    // The eye's ray goes on through the glass, to the curtain and to the room's back wall.
    let along = normalize(vec3f(n.z, 0.0, -n.x) + vec3f(1e-6, 0.0, 0.0));
    let up = cross(n, along);
    let ray = -input.viewDirection;
    let ahead = max(dot(ray, -n), 0.12);
    let slide = vec2f(dot(ray, along), dot(ray, up)) / ahead;
    let cloth = at + slide * CURTAIN_DEPTH / PANE;
    let room = at + slide * ROOM_DEPTH / PANE;

    // A dim room: paler toward the ceiling and the floor by the window, with a dark back.
    let wall = smoothstep(-1.0, 1.6, room.y) * 0.5 + 0.5 * value2(room * 1.7 + own * 40.0);
    var color = mix(vec3f(0.018, 0.016, 0.014), vec3f(0.06, 0.05, 0.04), wall);
    // Some windows have curtains, drawn by a share of their own, in folds.
    let open = 0.25 + 0.95 * other;
    let edge = abs(cloth.x - 0.5) * 2.0;
    let fold = sin(cloth.x * 46.0 + 3.0 * value2(vec2f(cloth.x * 9.0, cloth.y * 1.5)) + own * 9.0);
    let drawn = smoothstep(open - 0.02, open + 0.02, edge + 0.03 * fold + 0.06 * cloth.y);
    let linen = mix(vec3f(0.42, 0.39, 0.33), vec3f(0.5, 0.42, 0.3), own) * (0.7 + 0.3 * fold);
    color = mix(color, linen, drawn * step(0.3, own));
    // The frame around the opening shades the glass that lies behind it.
    let rim = min(min(at.x, 1.0 - at.x) * PANE.x, (1.0 - at.y) * PANE.y);
    s.baseColor = color * (0.55 + 0.45 * smoothstep(0.0, 0.18, rim));
    s.metalness = 0.0;
    // At night a share of the rooms has a lamp on: each of its own strength and warmth, brighter toward
    // the lamp under the ceiling, and softened to an even glow by a drawn curtain.
    let lamp = fract(own * 113.0 + other * 7.0);
    if (material.glow > 0.0 && lamp < material.lit) {
        let warm = mix(vec3f(1.0, 0.36, 0.09), vec3f(1.0, 0.6, 0.28), fract(own * 31.0));
        let strong = 0.3 + 0.9 * fract(other * 17.0);
        let near = 0.35 + 0.65 * exp(-2.2 * length(room - vec2f(0.3 + 0.4 * other, 0.95)));
        let shade = mix(near * (0.55 + 0.45 * wall), 0.75 * (0.7 + 0.3 * fold), drawn * step(0.3, own));
        // From far off a window is about a pixel, where the glare around it is what an eye sees.
        let far = 1.0 + 8.0 * smoothstep(60.0, 500.0, length(input.relativePosition));
        s.emissive = warm * (material.glow * far * strong * shade * (0.35 + 0.65 * smoothstep(0.0, 0.18, rim)));
    }
    // Dust dulls the glass in patches, and every old pane sits and bends a little of its own way.
    s.roughness = 0.04 + 0.1 * smoothstep(0.45, 0.9, value3(input.worldPosition * 2.7));
    let lie = vec2f(own - 0.5, other - 0.5) * 0.035;
    let wave = (vec2f(value3(input.worldPosition * 3.1), value3(input.worldPosition * 3.1 + 19.0)) - 0.5) * 0.03;
    s.normal = normalize(n + along * (lie.x + wave.x) + up * (lie.y + wave.y));
    return s;
}
`;

const VEHICLE_PAINT = /* wgsl */ `
/// The pale dust of the island's roads.
const DUST: vec3f = vec3f(0.3, 0.25, 0.18);

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The first texture coordinate tells how much dust lies here, which hides the coat's shine.
    let dust = clamp(input.uv.x, 0.0, 1.0);
    s.baseColor = mix(s.baseColor, DUST, 0.75 * dust);
    s.roughness = 0.5 + 0.4 * dust;
    s.clearcoat = 1.0 - 0.9 * dust;
    s.clearcoatRoughness = 0.05 + 0.3 * dust;
    s.clearcoatNormal = input.normal;
    return s;
}
`;

/** A vehicle's paint under a clear coat, with road dust where the mesh's texture coordinates put it. */
export function vehiclePaint({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({ wgsl: VEHICLE_PAINT });
}

const VEHICLE_GLASS = /* wgsl */ `
/// The meters that the texture coordinates cover, along the vehicle and up, and the depth, in
/// meters, that the vertex color's red counts in.
const PLACE: vec2f = vec2f(5.0, 2.4);
const DEEP: f32 = 4.0;
/// The share of the cabin's depth at which the near seats stand, and the space from seat to seat.
const SEAT_DEPTH: f32 = 0.35;
const SEAT_STEP: f32 = 0.78;

/// What a headlight shows at a place on its disc, from -1 to 1 each way: a mirrored bowl behind a
/// fluted lens. The ray is the eye's way on through the lens: across, up and in.
fn headlight(disc: vec2f, ray: vec3f) -> vec3f {
    let flute = 0.12 * sin(disc.x * 26.0);
    let deep = 0.75 * max(1.0 - dot(disc, disc), 0.0);
    let at = disc + (ray.xy / ray.z) * deep + vec2f(flute * deep, 0.0);
    let r = length(at);
    // The bowl faces its own middle, and mirrors the bright sky or the dim road.
    let bowl = normalize(vec3f(-at * 1.3, -1.0));
    let sent = reflect(normalize(ray), bowl);
    var color = mix(vec3f(0.06, 0.055, 0.05), vec3f(0.78, 0.8, 0.82), smoothstep(-0.35, 0.45, sent.y));
    // The rim shades its edge, and the bulb stands in a dark hole at its middle.
    color *= 1.0 - 0.7 * smoothstep(0.8, 1.02, r);
    color = mix(color, vec3f(0.03), 1.0 - smoothstep(0.17, 0.21, r));
    return mix(color, vec3f(0.85, 0.83, 0.75), 1.0 - smoothstep(0.08, 0.1, r));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.metalness = 0.0;
    s.roughness = 0.06;
    let at = vec2f(input.uv.x, 1.0 - input.uv.y) * PLACE;
    // The cabin stands upright behind a pane that leans, so the ray is measured level and straight up.
    let n = normalize(input.normal);
    let along = normalize(vec3f(n.z, 0.0, -n.x) + vec3f(1e-6, 0.0, 0.0));
    let inward = vec3f(along.z, 0.0, -along.x);
    // The coordinates may run either way along the glass. Their changes across the screen are read
    // before any branch, in uniform control flow.
    let run = dot(dpdx(input.relativePosition), along) * dpdx(input.uv.x)
        + dot(dpdy(input.relativePosition), along) * dpdy(input.uv.x);
    // A lens has no place of its own, and keeps the color of its mesh.
    if (at.y < 0.1) { return s; }
    let ray = -input.viewDirection;
    let facing = select(-1.0, 1.0, run >= 0.0);
    if (at.y < 0.8) {
        let disc = vec2f((input.uv.x - 0.5) / 0.4, (at.y / PLACE.y - 0.2) / 0.1);
        s.baseColor = headlight(disc, vec3f(dot(ray, along) * facing, ray.y, max(dot(ray, inward), 0.2)));
        s.roughness = 0.04;
        return s;
    }
    let ahead = max(dot(ray, inward), 0.15);
    let slide = vec2f(dot(ray, along) * facing, ray.y) / ahead;

    // The eye's ray goes on through the glass, past the near seats to the cabin's far side.
    let room = s.baseColor;
    let low = room.g * PLACE.y;
    let high = room.b * PLACE.y;
    let far = at + slide * room.r * DEEP;
    let near = at + slide * room.r * DEEP * SEAT_DEPTH;
    // Daylight comes in by the far windows, between their posts.
    let post = abs(fract(far.x / 1.05) - 0.5) * 1.05;
    let open = smoothstep(low - 0.02, low + 0.02, far.y) * (1.0 - smoothstep(high - 0.02, high + 0.02, far.y))
        * (1.0 - smoothstep(0.46, 0.49, post));
    var color = mix(vec3f(0.02, 0.018, 0.016), vec3f(0.13, 0.145, 0.15), open);
    color = mix(color, vec3f(0.05, 0.047, 0.042), smoothstep(high, high + 0.03, far.y));
    // The seats' backs and their headrests stand dark against it.
    let side = abs(fract(near.x / SEAT_STEP) - 0.5) * SEAT_STEP;
    let shoulder = low + 0.2 - 0.12 * smoothstep(0.14, 0.24, side);
    let back = (1.0 - smoothstep(0.22, 0.235, side)) * (1.0 - smoothstep(shoulder - 0.01, shoulder + 0.01, near.y));
    let rest = (1.0 - smoothstep(0.11, 0.125, side)) * (1.0 - smoothstep(low + 0.33, low + 0.345, near.y))
        * smoothstep(low + 0.2, low + 0.215, near.y);
    color = mix(color, vec3f(0.03, 0.027, 0.024), max(back, rest));
    s.baseColor = color;
    s.roughness = 0.03;
    if (room.r > 0.5) {
        // The screens at both ends curve round the cabin, so the sky they mirror changes across them.
        let bow = vec2f(0.3 * facing * (at.x - 1.5), 0.35 * (at.y - 0.5 * (low + high)));
        s.normal = normalize(n + along * bow.x + vec3f(0.0, bow.y, 0.0));
    }
    return s;
}
`;

const VEHICLE_TRIM = /* wgsl */ `
#import null3d::noise::{value2}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The first texture coordinate tells bare metal from the rest, and then how worn an edge is.
    let metal = step(0.475, input.uv.x);
    let edge = clamp((input.uv.x - 0.5 * metal) / 0.45, 0.0, 1.0);
    // The second one runs over the vehicle and up it, so the marks travel with it. Its way up comes
    // off again, which leaves the meters around the vehicle beside the meters over the road.
    let place = vec2f((input.uv.y * 5.0 - 0.8 * input.worldPosition.y) / 0.6, input.worldPosition.y);
    let coarse = value2(place * 9.0);
    let fine = 0.5 * value2(place * 45.0) + 0.5 * value2(place * 130.0);
    let worn = edge * edge * smoothstep(0.42, 0.72, 0.35 * coarse + 0.65 * fine);
    s.baseColor = s.baseColor * (0.92 + 0.16 * coarse) + (1.0 - metal) * vec3f(0.036, 0.034, 0.031) * worn;
    s.metalness = metal;
    s.roughness = mix(0.4 + 0.32 * coarse + 0.1 * fine + 0.15 * worn, 0.16 + 0.25 * coarse, metal);
    return s;
}
`;

/** A vehicle's bumpers, rubber, chrome and wheels: worn pale at their edges, and uneven in their shine. */
export function vehicleTrim({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({ wgsl: VEHICLE_TRIM, vertexColors: true });
}

/**
 * The soft shade under a vehicle, and thin ropes. Both are plain see-through surfaces, so one shader
 * draws them and the page builds one program for the two.
 */
const SHADE_AND_ROPE = /* wgsl */ `
struct Uniforms {
    // A rope's radius, in meters, or 0 for the shade under a vehicle.
    radius: f32,
    // The patch's half width and half length, in meters.
    half: vec2f,
    // The vehicle's half width and half length.
    body: vec2f,
    // How far the wheels stand to each side, and where the two axles lie along the vehicle.
    track: f32,
    front: f32,
    rear: f32,
}

/// The least radius that a rope draws with, in pixels.
const LEAST: f32 = 0.6;
/// The radii, in pixels, over which a rope changes from one even face to a round form.
const EVEN: f32 = 1.5;
const ROUND: f32 = 4.0;

/// The size of a pixel at a distance along the view, in meters.
fn pixelAt(distance: f32) -> f32 {
    return 2.0 * abs(distance) / (camera.projection[1][1] * frame.resolution.y);
}

/// The radius that a rope draws with at a distance along the view, in meters.
fn drawnRadius(distance: f32) -> f32 {
    return max(material.radius, LEAST * pixelAt(distance));
}

fn vertexOffset(input: VertexInput) -> vec3f {
    if (material.radius == 0.0) {
        return vec3f(0.0);
    }
    let place = object.worldMatrix * vec4f(input.position, 1.0);
    let more = drawnRadius((camera.viewProjection * place).w) - material.radius;
    return input.normal * more / length(object.worldMatrix[0].xyz);
}

fn rope(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let distance = (camera.viewProjection * vec4f(input.relativePosition, 1.0)).w;
    // A thin rope shows its lit side in one pixel and its shaded side in the next, which reads as
    // dashes. So it takes the light of one face that looks at the eye.
    let round = smoothstep(EVEN, ROUND, material.radius / pixelAt(distance));
    s.normal = normalize(mix(input.viewDirection, normalize(input.normal), round));
    // The square root keeps a dark rope in sight before a bright sky.
    s.alpha = sqrt(material.radius / drawnRadius(distance));
    return s;
}

fn surface(input: SurfaceInput) -> Surface {
    if (material.radius > 0.0) {
        return rope(input);
    }
    var s = defaultSurface(input);
    let at = (input.uv * 2.0 - 1.0) * material.half;
    // Under the floor little of the sky is seen, and more of it toward the edge.
    let out = length(max(abs(at) - material.body + 0.3, vec2f(0.0)));
    let floor = 0.74 * (1.0 - smoothstep(0.0, 0.55, out));
    // Each tire closes the ground off where it stands.
    let axle = min(abs(at.y - material.front), abs(at.y - material.rear));
    let tire = length(max(vec2f(abs(abs(at.x) - material.track), axle) - vec2f(0.06, 0.05), vec2f(0.0)));
    let touch = 0.92 * (1.0 - smoothstep(0.0, 0.3, tire));
    s.baseColor = vec3f(0.0);
    s.roughness = 1.0;
    s.alpha = 1.0 - (1.0 - floor) * (1.0 - touch);
    return s;
}
`;

/** How a vehicle stands on the road, in meters: its half width and length, its track and its axles. */
export interface Stance {
	readonly body: readonly [halfWidth: number, halfLength: number];
	readonly track: number;
	readonly front: number;
	readonly rear: number;
}

/** How far the soft dark patch under a vehicle reaches past its body, in meters. */
export const SHADE_REACH = 0.35;

/** The soft dark patch on the ground under a vehicle, where the sky's light does not reach. */
export function vehicleShade(
	{ materials }: Pick<SketchContext, 'materials'>,
	{ body, track, front, rear }: Stance,
): Material {
	return materials.shader({
		wgsl: SHADE_AND_ROPE,
		alphaMode: 'blend',
		depthWrite: false,
		specularIntensity: 0,
		// The ground is uneven, so the patch wins over a surface that lies a little higher.
		depthBias: { constant: -8, slopeScale: -8 },
		uniforms: {
			radius: 0,
			half: [body[0] + SHADE_REACH, body[1] + SHADE_REACH],
			body,
			track,
			front,
			rear,
		},
	});
}

/**
 * A thin rope or wire of one radius. Far off, where it would be thinner than a pixel, it draws about a
 * pixel wide and more see-through, so it fades with distance and never breaks into dashes.
 */
export function ropeSkin(
	{ materials }: Pick<SketchContext, 'materials'>,
	radius: number,
	color: string,
): Material {
	return materials.shader({
		wgsl: SHADE_AND_ROPE,
		alphaMode: 'blend',
		depthWrite: false,
		specularIntensity: 0,
		color,
		roughness: 1,
		uniforms: { radius, half: [0, 0], body: [0, 0], track: 0, front: 0, rear: 0 },
	});
}

/**
 * A vehicle's windows and lenses. A window mirrors the sky, most at a flat angle, and behind it lies a
 * dim cabin with its seats and the windows of its far side, which slide as the eye moves.
 */
export function vehicleGlass({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({ wgsl: VEHICLE_GLASS, vertexColors: true, ior: 1.75 });
}

const LAMP_GLASS = /* wgsl */ `
/// The light of a lit lamp, from 0 to 1.
struct Uniforms { glow: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    s.metalness = 0.0;
    s.roughness = 1.0;
    // The flame burns behind the middle of each pane, and the glass round it scatters some of its
    // light, least by the frame, so the lantern keeps its form.
    let at = vec2f(input.uv.x * 2.0 - 1.0, input.uv.y);
    let flame = exp(-26.0 * at.x * at.x - 30.0 * pow(at.y - 0.4 - 0.1 * abs(at.x), 2.0));
    let glass = 0.32 + 0.9 * exp(-1.6 * at.x * at.x - 5.0 * (at.y - 0.42) * (at.y - 0.42));
    // Far off, the lantern is smaller than a pixel. Its glare keeps it a point of light there.
    let away = length(input.relativePosition) / 45.0;
    let glare = 3.6 * clamp(away * away, 1.0, 9.3);
    let near = 1.0 - smoothstep(0.3, 1.0, away);
    s.emissive = material.glow
        * mix(vec3f(1.0, 0.56, 0.22) * glare, vec3f(1.0, 0.5, 0.17) * glass + vec3f(7.0, 4.6, 2.2) * flame, near);
    return s;
}
`;

/** The material of the lamps' glass, whose uniform switches them on. */
export type LampGlass = ReturnType<typeof lampGlass>;

/**
 * The lamps' glass: a flame behind warm panes, which stays a point of light from across the bay. The
 * mesh's texture coordinates run from 0 to 1 over each pane.
 */
export function lampGlass({ materials }: Pick<SketchContext, 'materials'>) {
	return materials.shader({
		wgsl: LAMP_GLASS,
		uniforms: { glow: 0 },
		// The glass covers panes that a model also draws, so it sits a step nearer.
		depthBias: { constant: -1, slopeScale: -1 },
	});
}

/** The material of the windows' glass, whose uniforms light the rooms behind it. */
export type WindowGlass = ReturnType<typeof windowGlass>;

/**
 * The windows' glass. It mirrors the sky, and behind it lie a dim room and, in some windows, drawn
 * curtains, which slide as the eye moves. The mesh's texture coordinates run from 0 to 1 over each
 * window, with a whole number across that names the window. `glow` is the light of a lit room, and
 * `lit` the share of the windows that are lit.
 */
export function windowGlass({ materials }: Pick<SketchContext, 'materials'>) {
	return materials.shader({ wgsl: WINDOW_GLASS, ior: 1.9, uniforms: { glow: 0, lit: 0 } });
}
