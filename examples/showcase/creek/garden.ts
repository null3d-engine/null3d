// The Creek garden's built things and its big rocks: the bronze Buddha on its oval slab, over a
// raised ledge of rough dark rock on the terrace; the roofed gate on its landing on the ridge, with
// a dragon at each end of its ridge and a lantern on each side; the lanterns by the creek and at
// the front; the mossy boulders by the gravel and on the slopes; and dark rocks in the edges of
// the shelves on the statue's hill. Each model is finished in Blender from a Tripo3D base
// (tools/samples/blender/creek_tripo.py), which the asset tool optimized and the sample-assets
// repository holds. Each part carries its own lower levels, so every copy picks its own level of
// detail. Places follow the concept picture, read from the opening view onto this land, and every
// model is seated on the lowest ground under its footprint, so no part of it hangs over a slope.
import { type LoadGltfOptions, type MeshArrays, math, type SketchContext } from '@null3d/engine';
import { groundedMaterial } from '@null3d/engine/ground';
import { type Part, partsOf, type Stand, standPart, tintedPart } from '../../lib/blender-models';
import { Noise, random } from '../../lib/procedural';
import { sampleUrl } from '../../lib/samples';
import { bronze } from './bronze';
import {
	alongFlight,
	bearingOf,
	flights,
	gravelPlace,
	groundHeight,
	groundSlope,
	LANDING,
	LEDGE,
	ledgeTop,
	onTop,
	rimRadius,
	STAIRS,
	statueYaw,
	streamHalf,
	streamZ,
	TERRACE,
} from './land';
import { type CreekParts, partsOf as creekParts } from './parts';
import { TREES, TRUNK } from './pines';
import { type BrokenPlace, standBroken, TEXTURED_MOSS } from './stones';
import {
	bankRock,
	boulderCaster,
	boulderRock,
	castInside,
	mossyRock,
	plainLanternOptions,
	type Scans,
	standRock,
} from './surfaces';

/** The models that the garden places. */
export interface GardenModels {
	readonly slab: Part;
	readonly statue: Part;
	readonly lantern: Part;
	readonly gate: Part;
	/** The glazed dragon that stands at each end of the gate's ridge. */
	readonly dragon: Part;
	/** The boulders, largest first; the third is the bank stone. */
	readonly boulders: readonly [Part, Part, Part];
}

/** The garden's model files, which a scene may download ahead of `loadGarden`. */
export const GARDEN_FILES = {
	statue: sampleUrl('sources/showcase/creek-garden/statue/statue.glb'),
	lantern: sampleUrl('sources/showcase/creek-garden/lantern/lantern.glb'),
	gate: sampleUrl('sources/showcase/creek-garden/gate/gate.glb'),
	dragon: sampleUrl('sources/showcase/creek-garden/dragon/dragon.glb'),
	boulder1: sampleUrl('sources/showcase/creek-garden/boulder-1/boulder-1.glb'),
	boulder2: sampleUrl('sources/showcase/creek-garden/boulder-2/boulder-2.glb'),
	boulder3: sampleUrl('sources/showcase/creek-garden/boulder-3/boulder-3.glb'),
} as const;

/**
 * How much of its measured error a boulder's lower level counts for. The level strays most over moss and
 * broken rock, whose grain hides it, so a boulder may take it nearer the camera than a model may.
 */
const BOULDER_STRAY = 2 / 3;

/** One boulder's part, whose lower levels take over nearer the camera. */
function coarser(part: Part): Part {
	const { mesh } = part;
	mesh.setLevels(
		mesh.levels.map((level) => ({ ...level, error: (level.error ?? 0) * BOULDER_STRAY })),
	);
	return part;
}

/** Loads every model at once, with the load options that `options` gives, such as a residency group. */
export async function loadGarden(
	{ assets }: SketchContext,
	options: LoadGltfOptions = {},
): Promise<GardenModels> {
	// The steps, the slab and the roof show at a slant, where a plain filter blurs them.
	const sharp: LoadGltfOptions = { anisotropy: 8, ...options };
	const [statue, lantern, gate, dragon, first, second, third] = await Promise.all(
		[
			GARDEN_FILES.statue,
			GARDEN_FILES.lantern,
			GARDEN_FILES.gate,
			GARDEN_FILES.dragon,
			GARDEN_FILES.boulder1,
			GARDEN_FILES.boulder2,
			GARDEN_FILES.boulder3,
		].map((file) => assets.loadGltf(file, sharp)),
	);
	const statueParts = partsOf(statue);
	return {
		slab: statueParts('slab'),
		statue: statueParts('statue'),
		lantern: partsOf(lantern)('lantern'),
		gate: partsOf(gate)('gate'),
		dragon: partsOf(dragon)('dragon'),
		boulders: [
			coarser(partsOf(first)('boulder-1')),
			coarser(partsOf(second)('boulder-2')),
			coarser(partsOf(third)('boulder-3')),
		],
	};
}

/** The turn about y that faces a model's front, its +z, from one point toward another. */
const facing = (from: readonly [number, number], to: readonly [number, number]) =>
	Math.atan2(to[0] - from[0], to[1] - from[1]);

/**
 * The models' footprints at their own size: how far each reaches from its middle on the ground, in
 * meters. The boulders' are a little inside their widest, since they taper to the ground.
 */
const REACH = { lantern: 0.88, gate: 2.4, boulder: [2.1, 1.4] } as const;
/** The two big boulders' heights at their own size, in meters. */
const BOULDER_HEIGHT = [3.9, 2.3] as const;
/** How far below the lowest ground under its footprint each model's foot stands, in meters. */
const SEAT = 0.03;

/**
 * The lowest ground under a footprint: its middle and two rings round it, so a model seated there
 * never hangs over the downhill side of a slope.
 */
export function lowestGround(x: number, z: number, reach: number): number {
	let low = groundHeight(x, z);
	for (const share of [0.5, 1])
		for (let k = 0; k < 24; k++) {
			const angle = (k / 24) * Math.PI * 2;
			const r = reach * share;
			low = Math.min(low, groundHeight(x + Math.cos(angle) * r, z + Math.sin(angle) * r));
		}
	return low;
}

/** Where the statue stands: the terrace's middle, facing down its flights. */
const STATUE_AT = [TERRACE.x, TERRACE.z] as const;
/**
 * The placed statue and slab's size against the model's own: a little under it, so the statue reads
 * as large against the garden from the opening view as the concept's does.
 */
const STATUE_SIZE = 0.97;
/** The cool tint over the slab's warm texture, which leaves its stone a light grey. */
const SLAB_TINT = '#e0ecfc';
/** How far the slab model's rim stands below its own origin, in meters at its own size. */
const SLAB_FOOT = 0.05;
/**
 * The slab model's half length and half width at its own size, in meters, and how far its outline
 * may swell past that oval, as a share: the ledge's top must reach past it all round.
 */
export const SLAB_REACH = { long: 4.27, wide: 2.74, swell: 0.05 } as const;

/** The gate faces along its line down the ridge, so the steps pass through it. */
const GATE_YAW = facing([TERRACE.x, TERRACE.z], [LANDING.x, LANDING.z]);
/** How far each gate lantern stands to the side of the gate's middle, and toward the creek. */
const GATE_LANTERN = { side: 3.9, front: 0.9 } as const;
/**
 * The roof dragons, in the gate model's own meters: how far each stands from the ridge's middle,
 * with its whole wave base over the solid ridge, short of the thin end curl, under which a sunk base
 * would show; the ridge's level top; and how deep its base sinks into the ridge, so the base does
 * not read as a plinth. Each faces out along the ridge.
 */
export const DRAGON = { end: 1.7, ridge: 3.77, sink: 0.14 } as const;

/** The lanterns away from the gate: one on the creek's near bank, and one at the front rim. */
const LANTERNS: readonly (readonly [number, number, number])[] = [
	[11.9, 20.8, 2.6],
	[3.6, 23.6, 0.4],
];

/** How high a lantern's fire box stands over its foot, in meters at the model's own size. */
const FLAME_HEIGHT = 1.12;

/** Where each lantern's flame burns: the gate's two, then the others. */
export const lanternFlames = (): readonly (readonly [number, number, number])[] =>
	gardenPlaces().lanterns.map(({ x, y, z, size }) => [x, y + FLAME_HEIGHT * size, z]);

/** A rock that the garden stands: which boulder, its place, its turn, its size and its sink. */
interface RockPlace {
	model: 0 | 1;
	x: number;
	z: number;
	yaw: number;
	size: number;
	/** How deep its foot sinks below the lowest ground under it, as a share of its height. */
	sink: number;
}

/**
 * The big boulders. The largest stands beside the gravel garden; the others lie on the slopes under
 * the terrace and on the banks' far side.
 */
const BOULDERS: readonly RockPlace[] = [
	{ model: 0, x: -9.5, z: 3.4, yaw: 0.6, size: 1.08, sink: 0.22 },
	{ model: 1, x: -17.6, z: 9.4, yaw: 2.1, size: 0.5, sink: 0.06 },
	{ model: 1, x: 17.4, z: 6.2, yaw: 4.4, size: 0.5, sink: 0.06 },
	{ model: 1, x: 4.2, z: -11.5, yaw: 1.2, size: 0.55, sink: 0.06 },
	{ model: 0, x: 15.2, z: -12.5, yaw: 3.3, size: 0.45, sink: 0.06 },
	{ model: 1, x: 6, z: 5.6, yaw: 5.1, size: 0.8, sink: 0.12 },
	// The steep back of the statue's hill, which the camera sees from outside the rim.
	{ model: 0, x: 5.4, z: -22.6, yaw: 0.9, size: 0.62, sink: 0.35 },
	{ model: 1, x: 11.2, z: -23.4, yaw: 2.6, size: 0.7, sink: 0.35 },
	{ model: 1, x: 8, z: -22.2, yaw: 4, size: 0.5, sink: 0.4 },
	{ model: 0, x: 13.6, z: -22, yaw: 5.2, size: 0.5, sink: 0.35 },
];

/**
 * The rock of the hill under the terrace, as the concept's mossy rock between its shrubs: how many
 * outcrops, each a group of a few rocks close together, and how many rocks to a group, from least
 * to most; how far a group's rocks spread; how far out from the terrace's middle the outcrops lie
 * (from the terrace's edge to near the slope's foot); the rocks' sizes; how deep they sink, as a
 * share of their height; and how far they keep from the steps' middle line and from the landing's
 * middle, in meters.
 */
const HILL = {
	groups: 32,
	group: [3, 5],
	spread: 1.5,
	reach: [TERRACE.top + 0.2, TERRACE.top + TERRACE.slope * 0.85],
	size: [0.26, 0.8],
	sink: [0.32, 0.58],
	stairs: STAIRS.half + 1.4,
	landing: LANDING.radius + 0.6,
} as const;

/**
 * The rocks in the edges and the faces of the hill's shelves: how many places are tried; how far from the terrace's
 * middle they lie; how far the ground must fall over how many meters for an edge; the sizes of the
 * rocks, in meters, and the power that makes small ones the most common; how close two may stand, as
 * a share of their sizes' sum; the noise over which a run of them breaks off; how far a rock's
 * footprint reaches, how far its top stands over the edge and how far its foot sinks under the
 * lowest ground, as shares of its size; and how many shapes they take and how far each is stretched
 * and leans. They keep off the steps, the landing and the garden's other rocks.
 */
const SHELF_ROCKS = {
	tries: 5000,
	out: [TERRACE.top - 0.4, TERRACE.top + 7.5],
	fall: 0.42,
	over: 0.6,
	size: [0.3, 0.95],
	small: 1.7,
	touch: 0.52,
	runs: -0.34,
	reach: 0.8,
	proud: 0.16,
	sunk: 0.9,
	shapes: 3,
	sides: [0.8, 1.25],
	lean: 0.3,
} as const;
/** How far an unstretched broken stone reaches over and under its middle, as a share of its size. */
const BROKEN_HALF = 0.6;

/** True for a footprint that would lie on or beside a flight of steps. */
const onStairs = (x: number, z: number, reach: number) =>
	flights().some((flight) => {
		const { t, side } = alongFlight(flight, x, z);
		return t > -0.15 && t < 1.15 && side < HILL.stairs + reach;
	});

/**
 * The outcrops in the wood behind the creek: how many groups lie there, how far they keep from the
 * water, and how far the wood reaches to each side of the garden's middle and back from it, in meters.
 */
const WOOD_ROCKS = { groups: 13, water: 2.5, across: 22, back: 24 } as const;

/** The outcrops on the hill: groups of small copies of the big boulders, sunk deep so they read as bedrock. */
function hillRocks(): RockPlace[] {
	const next = random(101);
	return rockGroups(HILL.groups, next, () => {
		const bearing = next() * Math.PI * 2;
		const out = HILL.reach[0] + (HILL.reach[1] - HILL.reach[0]) * Math.sqrt(next());
		return [TERRACE.x + Math.cos(bearing) * out, TERRACE.z + Math.sin(bearing) * out];
	});
}

/** The outcrops between the trees of the wood behind the creek, clear of the water, the gravel and the hill. */
function woodRocks(): RockPlace[] {
	const next = random(107);
	const clear = (x: number, z: number, reach: number) =>
		streamZ(x) - z > streamHalf(x) + WOOD_ROCKS.water + reach &&
		gravelPlace(x, z).edge > reach + 0.2 &&
		Math.hypot(x - TERRACE.x, z - TERRACE.z) > HILL.reach[1];
	return rockGroups(
		WOOD_ROCKS.groups,
		next,
		() => [(next() * 2 - 1) * WOOD_ROCKS.across, -next() * WOOD_ROCKS.back],
		clear,
	);
}

/**
 * Groups of small copies of the big boulders, sunk deep, about the points that `pick` gives, clear of
 * the steps, the terrace and the mapped pines, and where `clear` holds for a rock's reach.
 */
function rockGroups(
	groups: number,
	next: () => number,
	pick: () => readonly [number, number],
	clear: (x: number, z: number, reach: number) => boolean = () => true,
): RockPlace[] {
	const onPine = (x: number, z: number, reach: number) =>
		TREES.some(([, px, pz, , size]) => Math.hypot(x - px, z - pz) < reach + TRUNK * size + 0.1);
	const rocks: RockPlace[] = [];
	for (let group = 0, tries = 0; group < groups && tries < groups * 40; tries++) {
		const [gx, gz] = pick();
		const count = HILL.group[0] + Math.floor(next() * (HILL.group[1] - HILL.group[0] + 1));
		const mine: RockPlace[] = [];
		for (let k = 0; k < count; k++) {
			const [x, z] = [gx + (next() - 0.5) * 2 * HILL.spread, gz + (next() - 0.5) * 2 * HILL.spread];
			const size =
				HILL.size[0] + (HILL.size[1] - HILL.size[0]) * next() ** 1.5 * (k === 0 ? 1 : 0.7);
			const model = next() < 0.45 ? 0 : 1;
			const reach = REACH.boulder[model] * size;
			if (!onTop(x, z) || Math.hypot(x, z) > rimRadius(bearingOf(x, z)) - reach - 0.5) continue;
			if (Math.hypot(x - LANDING.x, z - LANDING.z) < HILL.landing + reach) continue;
			if (Math.hypot(x - TERRACE.x, z - TERRACE.z) < LEDGE.long + reach + 0.3) continue;
			if (onStairs(x, z, reach) || onPine(x, z, reach) || !clear(x, z, reach)) continue;
			const sink = HILL.sink[0] + (HILL.sink[1] - HILL.sink[0]) * next();
			mine.push({ model, x, z, yaw: next() * Math.PI * 2, size, sink });
		}
		if (mine.length === 0) continue;
		rocks.push(...mine);
		group++;
	}
	return rocks;
}

/**
 * The rock round the ledge: how many blocks stand round its edge, close enough to overlap, with
 * joints between them; their sizes, as small copies of the largest boulder; how far out from the
 * ledge's outline they stand, in meters; how far their tops wander about the ledge's top, in
 * meters, from below to above it; and how far the front's gap for the steps reaches each side of
 * their middle line.
 */
export const RING = {
	blocks: 24,
	size: [0.2, 0.3],
	out: 0.12,
	top: [-0.16, 0.06],
	gap: STAIRS.half + 0.35,
} as const;

/** A block of the ledge's ring, with how far its top stands over the ledge's top, in meters. */
type RingRock = RockPlace & { crown: number };

/**
 * The blocks of rock round the ledge's edge, with joints between them, so the ledge reads as the
 * hill's own rock rather than a disc set on it. The front stays open where the steps climb in.
 */
function ringRocks(ledge: Ledge): RingRock[] {
	const next = random(99);
	const blocks: RingRock[] = [];
	const n = ledge.outline.length;
	for (let b = 0; b < RING.blocks; b++) {
		const point = ledge.outline[Math.floor(((b + 0.5) / RING.blocks) * n) % n] as readonly [
			number,
			number,
		];
		if (point[1] > 0 && Math.abs(point[0]) < RING.gap) continue;
		const out = (Math.hypot(point[0], point[1]) + RING.out) / Math.hypot(point[0], point[1]);
		const [x, z] = ledgePoint(ledge, [point[0] * out, point[1] * out]);
		const size = RING.size[0] + (RING.size[1] - RING.size[0]) * next();
		const crown = RING.top[0] + (RING.top[1] - RING.top[0]) * next();
		blocks.push({ model: 0, x, z, yaw: next() * Math.PI * 2, size, sink: 0, crown });
	}
	return blocks;
}

/** The mossy outcrops at both sides of the ledge, as the concept has beside its statue. */
function outcrops(ledge: Ledge): RockPlace[] {
	return [
		{ side: -1, along: -0.6, model: 0 as const, size: 0.42, yaw: 0.8 },
		{ side: -1, along: 1.2, model: 1 as const, size: 0.45, yaw: 2.4 },
		{ side: 1, along: -0.4, model: 0 as const, size: 0.38, yaw: 4.1 },
		{ side: 1, along: 1.4, model: 1 as const, size: 0.4, yaw: 5.3 },
	].map(({ side, along, model, size, yaw }) => {
		const reach = REACH.boulder[model] * size;
		const [x, z] = ledgePoint(ledge, [side * (LEDGE.long + reach * 0.9), along]);
		return { model, x, z, yaw, size, sink: 0.25 };
	});
}

/** A model placed in the garden: its stand, and how far its footprint reaches on the ground. */
export interface Placed extends Stand {
	readonly reach: number;
}

/** The ledge under the statue: its middle, its turn, its outline in meters, and its top and foot. */
export interface Ledge {
	readonly x: number;
	readonly z: number;
	readonly yaw: number;
	/** The outline's points about the middle, in the ledge's own frame: across, then along. */
	readonly outline: readonly (readonly [number, number])[];
	readonly top: number;
	readonly foot: number;
}

/** Every placed thing in the garden, found from the land alone, so a test can check them. */
export interface GardenPlaces {
	readonly ledge: Ledge;
	readonly statue: Placed;
	readonly gate: Placed;
	/** The dragons on the gate's ridge, one at each end. */
	readonly dragons: readonly Stand[];
	readonly lanterns: readonly Placed[];
	readonly rocks: readonly (Placed & { readonly model: 0 | 1 })[];
	/**
	 * The blocks of rock round the ledge, which make it part of the hill: they stand on its edge, each
	 * with the height of its top.
	 */
	readonly ring: readonly (Placed & { readonly model: 0 | 1; readonly top: number })[];
}

/** A point of a ledge's outline, in world meters. */
export function ledgePoint(ledge: Ledge, point: readonly [number, number]): [number, number] {
	const [c, s] = [Math.cos(ledge.yaw), Math.sin(ledge.yaw)];
	// The ledge's own x runs across the statue, and its z along the statue's facing.
	return [ledge.x + point[0] * c + point[1] * s, ledge.z - point[0] * s + point[1] * c];
}

/** True for a point within the ledge's oval grown by a margin, in meters. */
export function nearLedge(ledge: Ledge, x: number, z: number, margin: number): boolean {
	const [c, s] = [Math.cos(ledge.yaw), Math.sin(ledge.yaw)];
	const [dx, dz] = [x - ledge.x, z - ledge.z];
	// The point in the ledge's own frame: the turn of ledgePoint, undone.
	const [across, along] = [dx * c - dz * s, dx * s + dz * c];
	return Math.hypot(across / (LEDGE.long + margin), along / (LEDGE.wide + margin)) < 1;
}

/**
 * True for a footprint of the given reach that meets the footprint of a rock or a ledge block whose
 * top stands over the height `above`; without one, of any rock or block.
 */
export function underRock(x: number, z: number, reach: number, above = -Infinity): boolean {
	const { rocks, ring } = gardenPlaces();
	return [...rocks, ...ring].some(
		(rock) =>
			Math.hypot(x - rock.x, z - rock.z) < rock.reach + reach &&
			rock.y + BOULDER_HEIGHT[rock.model] * rock.size > above,
	);
}

/** A rock in a shelf's edge or face: where its middle stands, its turn, its size and its vertical stretch. */
export interface ShelfRock extends BrokenPlace {
	readonly tall: number;
	readonly reach: number;
}

let shelfList: readonly ShelfRock[] | undefined;

/**
 * The rocks in the edges of the hill's shelves, found once from the land: broken runs of rough rocks,
 * each let into a shelf's edge or into its face, and tall enough that its foot lies in the ground
 * below. They break the faces, so no shelf reads as one smooth cut.
 */
export function shelfRocks(): readonly ShelfRock[] {
	shelfList ??= placeShelfRocks();
	return shelfList;
}

function placeShelfRocks(): ShelfRock[] {
	const next = random(76);
	const noise = new Noise(76);
	const { out, over, fall, size: sizes, reach: share } = SHELF_ROCKS;
	const { gate, lanterns } = gardenPlaces();
	const placed: ShelfRock[] = [];
	for (let k = 0; k < SHELF_ROCKS.tries; k++) {
		const bearing = next() * Math.PI * 2;
		const far = math.lerp(out[0], out[1], next());
		const [x, z] = [TERRACE.x + Math.cos(bearing) * far, TERRACE.z + Math.sin(bearing) * far];
		const size = math.lerp(sizes[0], sizes[1], next() ** SHELF_ROCKS.small);
		const turn = next() * Math.PI * 2;
		if (noise.fbm2(x * 0.45, z * 0.45, 2) < SHELF_ROCKS.runs) continue;
		const [sx, sz] = groundSlope(x, z, over / 2);
		const steep = Math.hypot(sx, sz);
		if (steep < 1e-3) continue;
		// An edge or a face: the ground falls away on the low side.
		const here = groundHeight(x, z);
		const [ux, uz] = [(sx / steep) * over, (sz / steep) * over];
		if (here - groundHeight(x - ux, z - uz) < fall) continue;
		const reach = size * share;
		if (Math.hypot(x, z) > rimRadius(bearingOf(x, z)) - size - 0.5) continue;
		if (Math.hypot(x - LANDING.x, z - LANDING.z) < LANDING.radius + reach) continue;
		if (onStairs(x, z, reach - 0.5) || underRock(x, z, reach * 0.3, here - over)) continue;
		if ([gate, ...lanterns].some((m) => Math.hypot(x - m.x, z - m.z) < m.reach + size)) continue;
		if (TREES.some(([, px, pz, , s]) => Math.hypot(x - px, z - pz) < reach + TRUNK * s + 0.1))
			continue;
		const crowds = (other: ShelfRock) =>
			Math.hypot(x - other.x, z - other.z) < SHELF_ROCKS.touch * (size + other.size);
		if (placed.some(crowds)) continue;
		const top = here + SHELF_ROCKS.proud * size;
		const foot = lowestGround(x, z, reach) - SHELF_ROCKS.sunk * size;
		const tall = Math.max((top - foot) / (2 * BROKEN_HALF * size), 1);
		placed.push({ x, y: top - tall * BROKEN_HALF * size, z, turn, size, tall, reach });
	}
	return placed;
}

let placeList: GardenPlaces | undefined;

/** Where everything stands, found once. */
export function gardenPlaces(): GardenPlaces {
	if (placeList) return placeList;
	const noise = new Noise(93);
	const yaw = statueYaw();
	// The outline wanders in broken facets, and its front is cut back where the top flight climbs in.
	const outline = Array.from({ length: LEDGE.points }, (_, k) => {
		const angle = (k / LEDGE.points) * Math.PI * 2;
		const facet = Math.floor((k / LEDGE.points) * RING.blocks);
		const wander =
			1 +
			LEDGE.rough * noise.fbm2(Math.cos(angle) * 2 + 7, Math.sin(angle) * 2, 3) +
			0.05 * noise.value2(facet * 3.1 + 0.5, 11);
		const [x, z] = [Math.cos(angle) * LEDGE.long * wander, Math.sin(angle) * LEDGE.wide * wander];
		const cut = z > 0 && Math.abs(x) < STAIRS.half + 0.1;
		return [x, cut ? Math.min(z, LEDGE.wide - LEDGE.cut) : z] as const;
	});
	const shape = { x: STATUE_AT[0], z: STATUE_AT[1], yaw, outline, top: ledgeTop(), foot: 0 };
	let low = Infinity;
	for (const point of [[0, 0] as const, ...outline]) {
		const [x, z] = ledgePoint(shape, point);
		low = Math.min(low, groundHeight(x, z));
	}
	const ledge: Ledge = { ...shape, foot: low - LEDGE.foot };
	const seated = (x: number, z: number, turn: number, size: number, reach: number, sink = 0) => ({
		x,
		y: lowestGround(x, z, reach) - SEAT - sink,
		z,
		yaw: turn,
		size,
		reach,
	});
	const [sx, sz] = [Math.cos(GATE_YAW), -Math.sin(GATE_YAW)];
	const [fx, fz] = [Math.sin(GATE_YAW), Math.cos(GATE_YAW)];
	const gateLanterns = [-1, 1].map((side) =>
		seated(
			LANDING.x + sx * side * GATE_LANTERN.side + fx * GATE_LANTERN.front,
			LANDING.z + sz * side * GATE_LANTERN.side + fz * GATE_LANTERN.front,
			GATE_YAW,
			1,
			REACH.lantern,
		),
	);
	const gate = seated(LANDING.x, LANDING.z, GATE_YAW, 1, REACH.gate);
	// One model at each end, turned to face out along the ridge, never mirrored.
	const dragons = [-1, 1].map((side) => ({
		x: gate.x + sx * side * DRAGON.end * gate.size,
		y: gate.y + (DRAGON.ridge - DRAGON.sink) * gate.size,
		z: gate.z + sz * side * DRAGON.end * gate.size,
		yaw: gate.yaw + (side * Math.PI) / 2,
		size: gate.size,
	}));
	const ring = ringRocks(ledge).map((rock) => {
		const reach = REACH.boulder[rock.model] * rock.size;
		const ground = lowestGround(rock.x, rock.z, reach);
		// Each block's top stands its crown over the ledge's top, sunk as deep as that asks, and never
		// less than seated, so no block hangs over the slope below it.
		const height = BOULDER_HEIGHT[rock.model] * rock.size;
		const sink = Math.max(0, ground - SEAT + height - (ledge.top + rock.crown));
		const place = seated(rock.x, rock.z, rock.yaw, rock.size, reach, sink);
		return { ...place, model: rock.model, top: place.y + height };
	});
	const placeRock = (rock: RockPlace) => ({
		...seated(
			rock.x,
			rock.z,
			rock.yaw,
			rock.size,
			REACH.boulder[rock.model] * rock.size,
			rock.sink * BOULDER_HEIGHT[rock.model] * rock.size,
		),
		model: rock.model,
	});
	const fixed = [...BOULDERS, ...outcrops(ledge)].map(placeRock);
	const rocks = [...fixed, ...[...hillRocks(), ...woodRocks()].map(placeRock)];
	placeList = {
		ledge,
		statue: {
			x: STATUE_AT[0],
			y: ledge.top + SLAB_FOOT * STATUE_SIZE,
			z: STATUE_AT[1],
			yaw,
			size: STATUE_SIZE,
			reach: LEDGE.long,
		},
		gate,
		dragons,
		lanterns: [
			...gateLanterns,
			...LANTERNS.map(([x, z, turn]) => seated(x, z, turn, 1, REACH.lantern)),
		],
		ring,
		rocks,
	};
	return placeList;
}

/** The linear color of the ledge's dark rock, under the moss on its top's rim and its upper sides. */
const LEDGE_ROCK = [0.05, 0.042, 0.033] as const;

/**
 * The ledge's mesh: a flat top inside its outline, a rough chamfer, and sides that flare a little
 * out and down to its foot, with moss over the top's rim and patches on the upper sides.
 */
function ledgeArrays(ledge: Ledge): MeshArrays {
	const noise = new Noise(95);
	const positions: number[] = [];
	const colors: number[] = [];
	const indices: number[] = [];
	const n = ledge.outline.length;
	// The rings, from the top's middle out and down: the top's rim, the chamfer, and the foot.
	const rings = [
		{ out: 0, down: 0, moss: 0.85 },
		{ out: 0.08, down: 0.1, moss: 0.6 },
		{ out: 0.2, down: ledge.top - ledge.foot, moss: 0 },
	];
	const add = (x: number, y: number, z: number, moss: number) => {
		const shade = 0.8 + 0.35 * noise.value2(x * 2.3, z * 2.3 + y);
		const m = Math.min(1, Math.max(0, moss + 0.35 * noise.value2(x * 1.4 + 3, z * 1.4)));
		positions.push(x, y, z);
		for (let c = 0; c < 3; c++)
			colors.push(
				((LEDGE_ROCK[c] as number) +
					((TEXTURED_MOSS[c] as number) - (LEDGE_ROCK[c] as number)) * m) *
					shade,
			);
	};
	// The top: a fan from the middle, flat, bare under the slab and mossy in the band round it.
	add(ledge.x, ledge.top, ledge.z, 0);
	for (let k = 0; k < n; k++) {
		const [x, z] = ledgePoint(ledge, ledge.outline[k] as readonly [number, number]);
		add(x, ledge.top, z, 0.85);
	}
	for (let k = 0; k < n; k++) indices.push(0, 1 + ((k + 1) % n), 1 + k);
	// The sides: each ring of the outline pushed out and down, with rough wander, joined by quads.
	const side = positions.length / 3;
	for (let k = 0; k <= n; k++) {
		const point = ledge.outline[k % n] as readonly [number, number];
		const length = Math.hypot(point[0], point[1]);
		rings.forEach(({ out, down, moss }, ring) => {
			const wander = ring === 0 ? 0 : 0.06 * noise.value2(k * 0.7, ring * 3.1);
			const grow = (length + out + wander) / length;
			const [x, z] = ledgePoint(ledge, [point[0] * grow, point[1] * grow]);
			add(x, ledge.top - down, z, moss);
		});
	}
	const per = rings.length;
	for (let k = 0; k < n; k++)
		for (let ring = 0; ring < per - 1; ring++) {
			const a = side + k * per + ring;
			const b = side + (k + 1) * per + ring;
			indices.push(a, b, a + 1, b, b + 1, a + 1);
		}
	return {
		positions: new Float32Array(positions),
		colors: new Float32Array(colors),
		indices: new Uint32Array(indices),
		computeNormals: true,
	};
}

/**
 * Stands the garden's models: the statue on its slab over the rock ledge, the gate with its roof
 * dragons and its two lanterns, the other lanterns and the boulders; and sets the rocks
 * in the edges of the hill's shelves. Returns a test of whether a point lies under one of them, where nothing grows.
 */
export function createGarden(
	ctx: SketchContext,
	models: GardenModels,
	scans: Scans,
	parts: Pick<CreekParts, 'brokenStones'> = creekParts(),
): (x: number, z: number) => boolean {
	const { scene, geometry, materials } = ctx;
	const stoneMaterial = mossyRock(materials, scans, { foot: 0.12 });
	const places = gardenPlaces();
	standRock(scene, geometry.fromArrays(ledgeArrays(places.ledge)), stoneMaterial);
	// The slab's stone reads grey, as the concept's does, under a cool tint over its warm texture,
	// on a copy of its material, which it shares with the statue.
	standPart(ctx, models.slab, [places.statue], tintedPart(materials, models.slab, SLAB_TINT, 0.85));
	standPart(ctx, models.statue, [places.statue], bronze(materials, models.statue));
	standPart(ctx, models.gate, [places.gate], models.gate.material);
	standPart(ctx, models.dragon, places.dragons, models.dragon.material);
	// The ground's moss climbs each lantern's foot. A plain tier start draws the lantern with its own
	// maps and colors, since the tier loads no ground picture.
	const lantern = scans.plain
		? materials.standard(plainLanternOptions(models.lantern.maps))
		: (() => {
				const { map, normalMap } = models.lantern.maps;
				return groundedMaterial(ctx, {
					ground: scans.ground,
					...(map && { map }),
					...(normalMap && { normalMap }),
					roughness: 0.92,
					height: 0.1,
				});
			})();
	standPart(ctx, models.lantern, places.lanterns, lantern);
	const boulders = boulderRock(materials, scans);
	const caster = boulderCaster(materials, scans);
	for (const model of [0, 1] as const) {
		const part = models.boulders[model];
		const mine = [...places.rocks, ...places.ring].filter((rock) => rock.model === model);
		castInside(scene, part.mesh, standPart(ctx, part, mine, boulders, false), mine, caster);
	}
	// The rocks in the shelves' edges: dark stones cut by flat faces, as the banks wear them.
	const cut = { ...SHELF_ROCKS, seed: 91, cover: 0.45, next: random(77) };
	if (parts.brokenStones) standBroken(ctx, shelfRocks(), bankRock(materials, scans), cut);
	return underGarden;
}

let feetList: readonly Pick<Placed, 'x' | 'z' | 'reach'>[] | undefined;

/**
 * True for a point under the statue, the gate, a lantern, a boulder or a rock in a shelf's edge,
 * where nothing grows.
 */
export function underGarden(x: number, z: number): boolean {
	if (!feetList) {
		const places = gardenPlaces();
		feetList = [
			places.statue,
			places.gate,
			...places.lanterns,
			...places.rocks,
			...places.ring,
			...shelfRocks(),
		];
	}
	return feetList.some((f) => Math.hypot(x - f.x, z - f.z) < f.reach);
}
