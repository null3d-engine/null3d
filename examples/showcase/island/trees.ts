// The island's trees: tall cypresses on the upper slopes and along the lanes, wide umbrella pines by
// the coast, low olives in groves and holm oaks in the forest, each where the town plan puts it, with
// oleanders along the lanes. The pines, olives, oaks, oleanders and cypresses are models built by
// script in Blender (`models.ts`): near copies draw as meshes whose levels thin with distance and
// sway in the wind, and far ones hand over to the engine's octahedral cards, baked from each plant
// by the island's build, so the whole forest fits one view. Code-built spires stand in for the
// cypress model if it cannot load.
import {
	type Camera,
	type InstanceBatch,
	type LoadGltfOptions,
	type MeshGeometry,
	math,
	type PerspectiveCamera,
	type QualityPreset,
	quat,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import {
	createImpostors,
	handOverCards,
	handOverDistance,
	handOverMeshes,
	handOverSwitches,
	type ImpostorBatch,
	viewRows,
} from '@null3d/impostors';
import { createWind, type Wind } from '@null3d/wind';
import { type Stand, type SwayLook, standPart, swayingPart } from '../../lib/blender-models';
import { markPlant } from '../../lib/layers';
import { Noise, random } from '../../lib/procedural';
import { createSway, type Sway } from '../../lib/sway';
import { ledgeScrub } from './cliff-shape';
import { CROP_KINDS, crop } from './crops';
import { HEAP_LEAVES, HEAP_LEVELS, LOOSE_LEAVES, leafDrift, leafHeaps } from './fallen';
import { FLOWER_ERRORS, type FlowerKind, type FlowerPart, flowerClump } from './flowers';
import { gardenPlants, inGardens } from './gardens';
import { footpath, inCore, underChurch } from './ground';
import { BAY, beachShare, golfShare, harbourShare, inland, TOWN, townShare } from './island';
import { type Build, build, type Color, cypress, finish, quad, triangle } from './kit';
import {
	DAISY_ERRORS,
	daisies,
	packTurf,
	TURF_BRIGHTEST,
	TURF_CORNER,
	TURF_ERRORS,
	TURF_SCALE,
	TURF_STEP,
	turf,
} from './lawn';
import { LEAF_LIGHT } from './leaf-light';
import { unmirrored } from './mirror';
import {
	loadPlants,
	loadShadeTree,
	type Plant,
	type PlantCard,
	type PlantKind,
	type Species,
} from './models';
import { placeShare } from './objects';
import { atOnce, type Pace } from './pace';
import {
	CHURCH_AT,
	CYPRESS,
	canopyAt,
	drawnGround,
	facedGround,
	fillSpots,
	groundHeight,
	inWater,
	LOTS,
	type Lot,
	OAK,
	OLIVE,
	ROADS,
	roadEdge,
	SQUARE,
	shrubSpots,
	slopeAt,
	standing,
	standsFrom,
	type TreeSpot,
	treeSpots,
	UMBRELLA,
} from './plan';
import { gardenRows, type RowPlant } from './plots';
import {
	buildShare,
	createPresetFit,
	every,
	inOrder,
	type PerPreset,
	type PlantStand,
	type PresetFit,
	type Thinned,
} from './preset-fit';
import {
	besideRoadWall,
	clearOfWalls,
	GARDEN_MARGIN,
	gardenFootScrub,
	HOUSE_LOTS,
	knobPlan,
	onRetainingWall,
	parkLawns,
	parkPlans,
	plantedGround,
	plantFoot,
	shelfScrub,
	squareFloor,
	squareStoneHeight,
	townGardens,
	wallEndScrub,
} from './town';
import { loadVines, standVines, vinePlaces } from './vines';
import {
	bankGrowth,
	dryTuft,
	type FloorSpot,
	fieldStone,
	GRIT_ERROR,
	gritPatch,
	insideHouses,
	type Posy,
	pavingEdge,
	STONE_ERROR,
	TUFT_ERROR,
	wallFoot,
} from './weeds';
import { contextOf, type Part } from './without';

/** The share of the plan's trees that each preset stands on the island. */
export const TREE_SHARE: Record<QualityPreset, number> = {
	low: 0.3,
	medium: 0.55,
	high: 0.8,
	ultra: 1,
};

/** The share of the plan's trees and shrubs at a preset. */
export const treeShare: PerPreset = (preset) => TREE_SHARE[preset];

/**
 * The share of its preset's planting that the lowest quality tier stands: the tier draws a coarser
 * planting level, a quarter of the trees, shrubs, undergrowth, turf, weeds, crops, flowers and
 * vines (D-590). The tier's end gives the preset's own share back.
 */
export const TIER_PLANTING = 0.25;

/** How many times nearer a tree hands its meshes over to its card in the lowest quality tier. */
const TIER_HAND_OVER = 2;

/** The distance past which the fallback spires' far cypresses draw, as their plainest form, in meters. */
const FAR_SPIRES: Record<QualityPreset, number> = { low: 90, medium: 130, high: 130, ultra: 300 };

/** The wind field's box around the camera, in meters, and the cells across it. */
const WIND_BOX = 160;
const WIND_GRID = 64;

/** How much farther the daisies show than the blades, since a white flower stands out. */
const DAISY_SHOWS = 1.6;
/** How far a pad of a park's turf draws at each preset, in meters: past it the ground's map does. */
const TURF_REACH: Record<QualityPreset, number> = { low: 16, medium: 26, high: 40, ultra: 60 };
/** The tufts of dry grass on the town's banks at High, and their color: straw with a little green. */
const BANK_TUFTS = 52000;
/** Groups of flowers in bloom by the old olive and along the square's edge, where visitors walk. */
const POSIES: readonly Posy[] = [
	{ x: -73.6, z: 200.3, count: 28, bloom: 'chamomile' },
	{ x: -78.9, z: 200.5, count: 21, bloom: 'poppy' },
	{ x: -76, z: 198.9, count: 22, bloom: 'mallow' },
	{ x: -71.2, z: 199.1, count: 24, bloom: 'poppy' },
];
/** How far off a tuft of it still shows, in meters. Its blades stand about a pixel high there. */
const BANK_REACH = 300;
const BANK_COLOR = '#8d7a43';

/**
 * The layer that the sun sees and no camera does, for shadow casters that the views leave out. It
 * stands above every layer that the camera's guard takes for a solid thing.
 */
export const CASTER_LAYER = (1 << 31) >>> 0;
/**
 * How far from the camera a tree's shadow falls from its own leaves, in meters. Past it the tree's
 * card casts, since a far shadow map's texels are wider than a spray of leaves.
 */
const LEAF_CASTER_REACH = 60;
/** How much farther the leaves cast than the cards start, as a share, so no tree loses its shadow. */
const CASTER_OVERLAP = 1.1;

/** The room that a planted bush and a wild one leave to a road's low wall, in meters. */
const BUSH_ROOM = 1;
const SCRUB_ROOM = 3;

/** How far the far canopy draws, in meters: past the whole island from any view. */
const FILL_REACH = 6000;

/** Each planted kind's number in the plan, and the model that stands it. */
const KINDS: readonly { readonly kind: number; readonly species: Species }[] = [
	// A tall bare red trunk under a wide flat dark crown of needles.
	{ kind: UMBRELLA, species: 'stone-pine' },
	// A short gnarled trunk under fine silver-green leaves.
	{ kind: OLIVE, species: 'olive' },
	// A round dark crown, full to the ground, for the forest and the square's shade.
	{ kind: OAK, species: 'holm-oak' },
];

/** The margin that keeps a rim shrub's roots off a road's edge, in meters. */
const SCRUB_ROAD_CLEAR = 3;

/**
 * The scrub that grows along the rim of each bare patch on the hills, so a strip of bare ground
 * never meets the wood in a straight edge. The plan's own shrubs keep clear of the town's ground,
 * the fairways and the beach, which leaves the strips between them bare. A spot takes scrub where
 * the ground is steep and a wood stands a few meters off, clear of roads, the beach, the fairways
 * and the town's core. The spots are fixed, so every preset stands the same ones. They are placed
 * at their first read.
 */
export const edgeScrub = (): readonly TreeSpot[] => (scrub ??= placeEdgeScrub());
let scrub: readonly TreeSpot[] | undefined;

/** Whether a place lies on the steep bank of the harbor or the coast, where no quay stands. */
const onSteepShore = (x: number, z: number, shore: number): boolean =>
	shore > 3 && shore < 45 && beachShare(x, z) < 0.15 && slopeAt(x, z) > 0.55;

/** One bush of the scrub. */
const bush = (x: number, z: number, scale: number): TreeSpot => ({
	kind: 0,
	x,
	y: groundHeight(x, z),
	z,
	turn: 0,
	scale,
});

/** Places the scrub along the rims of the bare patches, and on the steep banks by the water. */
function placeEdgeScrub(): TreeSpot[] {
	let seed = 1729;
	const next = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	/** The nearest tree stands between these distances, in meters, for a rim. */
	const [RIM_NEAR, RIM_FAR] = [5, 18];
	const step = 4;
	// The trees, in buckets ten meters across, so a rim finds its nearest without a scan.
	const bucket = 10;
	const bcell = (value: number) => Math.floor(value / bucket);
	const trees = new Map<string, TreeSpot[]>();
	for (const spot of [...treeSpots(), ...fillSpots()]) {
		const key = `${bcell(spot.x)},${bcell(spot.z)}`;
		const list = trees.get(key);
		if (list) list.push(spot);
		else trees.set(key, [spot]);
	}
	const nearestTree = (x: number, z: number): number => {
		let near = Number.POSITIVE_INFINITY;
		for (let a = -2; a <= 2; a++)
			for (let b = -2; b <= 2; b++)
				for (const spot of trees.get(`${bcell(x) + a},${bcell(z) + b}`) ?? [])
					near = Math.min(near, Math.hypot(spot.x - x, spot.z - z));
		return near;
	};
	// The cells that a road's own width and its verge take, at the grid's step.
	const cell = (value: number) => Math.floor(value / step);
	const held = new Set<string>();
	for (const road of ROADS)
		for (const point of road.points) {
			const reach = Math.ceil((road.half + SCRUB_ROAD_CLEAR) / step);
			for (let a = -reach; a <= reach; a++)
				for (let b = -reach; b <= reach; b++) held.add(`${cell(point.x) + a},${cell(point.z) + b}`);
		}
	const spots: TreeSpot[] = [];
	for (let x = -440; x <= 440; x += step)
		for (let z = -400; z <= 400; z += step) {
			const px = x + (next() - 0.5) * step * 0.75;
			const pz = z + (next() - 0.5) * step * 0.75;
			const shore = inland(px, pz);
			if (onSteepShore(px, pz, shore) && !held.has(`${cell(px)},${cell(pz)}`) && next() < 0.6)
				spots.push(bush(px, pz, 0.6 + next() * 0.9));
			if (shore < 10 || beachShare(px, pz) > 0.15 || golfShare(px, pz) > 0.02) continue;
			if (townShare(px, pz) > 0.6 || held.has(`${cell(px)},${cell(pz)}`)) continue;
			if (slopeAt(px, pz) < 0.25) continue;
			const near = nearestTree(px, pz);
			if (near < RIM_NEAR || near > RIM_FAR) continue;
			if (next() > 0.65) continue;
			// Scrub grows in clumps, so a rim reads from across the bay.
			for (let k = 0; k < 3; k++) {
				const ox = px + (next() - 0.5) * 4;
				const oz = pz + (next() - 0.5) * 4;
				spots.push(bush(ox, oz, 1.2 + next() * 1.2));
			}
		}
	return spots;
}

/**
 * The height on the screen at which a plant hands its meshes over to its card: small enough that
 * the card's flatness cannot show. It counts the rows that thin the leaf cards, so a dense screen
 * swaps at the size to the eye of a plain one, and the mesh keeps the same share of its leaves at
 * the swap. So one baked card serves every preset, screen and render scale.
 */
export const CARD_HAND_OVER_PIXELS = 40;
/** The same for a cypress, whose column stands a quarter as wide as it is tall, so it covers as little. */
const SPIRE_HAND_OVER_PIXELS = 90;
/**
 * The lower levels that a tree's wood draws at each preset. A preset whose coarsest level would
 * switch a few meters before the card hand-over draws one level fewer: on the largest trees that
 * switch lands a fraction of a second before the card's, so a tree would change twice at route
 * speed. The leaves thin their cards with distance, so their levels switch with no visible step.
 */
const LEVELS_DRAWN: Record<QualityPreset, number> = { low: 2, medium: 1, high: 2, ultra: 2 };

/** The side of the grid that stands the forest floor's plants, in meters. */
const FLOOR_CELL = 3.6;
/** The share of that grid's spots that each preset stands. */
const FLOOR_SHARE: Record<QualityPreset, number> = {
	low: 0.22,
	medium: 0.45,
	high: 0.75,
	ultra: 1,
};
/**
 * How far the floor's plants draw, in meters, at each preset: a bush a few dozen pixels wide still
 * reads at the far edge, and the band keeps a closed wood's floor to a bounded number of instances.
 */
const FLOOR_REACH: Record<QualityPreset, number> = { low: 24, medium: 34, high: 48, ultra: 66 };
/** Under this share of canopy the floor takes only fallen leaves, with no undergrowth. */
const FLOOR_SHADE = 0.35;

/** How far from the asphalt the growth at a wall's foot keeps, in meters. */
const ROAD_CLEAR = 0.1;

/** The tints of the fallen leaves: chestnut, oak and olive browns, and grey litter. */
const LITTER_TINTS = [
	[0.34, 0.24, 0.12],
	[0.3, 0.26, 0.14],
	[0.26, 0.24, 0.17],
	[0.38, 0.3, 0.17],
	[0.22, 0.2, 0.14],
] as const;

/** The tint of a patch of leaves, for a number from 0 to 1. */
const leafTint = (pick: number): (typeof LITTER_TINTS)[number] =>
	LITTER_TINTS[Math.floor(pick * LITTER_TINTS.length)] ?? LITTER_TINTS[0];

/** How far to each side of a road's edge its fallen leaves gather, in meters. */
const ROAD_LEAVES = 0.9;

/**
 * Whether a point lies inside a house's footprint. Each plot's reach is a short radius, so a place
 * looks for its own and its neighbours' plots, which are listed under a coarse grid.
 */
function onHouse(): (x: number, z: number) => boolean {
	const side = 10;
	const listed = new Map<string, Lot[]>();
	for (const lot of LOTS) {
		const reach = lot.reach + 2;
		for (let i = Math.floor((lot.x - reach) / side); i <= Math.floor((lot.x + reach) / side); i++)
			for (
				let j = Math.floor((lot.z - reach) / side);
				j <= Math.floor((lot.z + reach) / side);
				j++
			) {
				const key = `${i},${j}`;
				const list = listed.get(key);
				if (list) list.push(lot);
				else listed.set(key, [lot]);
			}
	}
	return (x, z) => {
		const key = `${Math.floor(x / side)},${Math.floor(z / side)}`;
		for (const lot of listed.get(key) ?? [])
			if (Math.hypot(x - lot.x, z - lot.z) < lot.reach + 2) return true;
		return false;
	};
}

/** How far from a tree's middle its root flare reaches, in meters for each unit of its scale. */
const FLARE = 0.55;
/** The same for a bush's stems. */
const BUSH_FOOT = 0.3;

/** How far past the town's own radius the growth of its banks runs, in meters. */
const BANK_MARGIN = 15;
/** How far the banks' growth keeps from the walls, whose foot has a growth of its own, in meters. */
const WALL_CLEAR = 0.3;

/** All that grows and lies on the town's open ground: at the walls, at the square's edge, on the banks. */
/** How far from a wall the leaves gather, in meters. */
const WALL_LEE = 0.9;
/** The circle of thick growth around the church, and the distance between its places, in meters. */
const CHURCH_BANKS = 46;
const CHURCH_BANK_STEP = 0.38;
/** The steepest ground that a planted plot of the open land takes. */
const GARDEN_SLOPE = 0.5;
/** How far away the gardens' rows still draw, in meters: they tell the plots apart from the air. */
const GARDEN_REACH = 420;

function townGrowth(): ReturnType<typeof bankGrowth> & {
	/** Whether a place on a bank grows grass, thinner toward the footpaths. */
	readonly grassy: (x: number, z: number) => boolean;
	/** The plants of the gardens' rows. */
	readonly rows: RowPlant[];
} {
	const offRoad = (x: number, z: number) => roadEdge(x, z) > ROAD_CLEAR && !inWater(x, z);
	const housed = insideHouses(LOTS, WALL_CLEAR);
	const walled = onRetainingWall();
	const lawns = parkLawns();
	const paving = squareFloor();
	const dug = inGardens(townGardens());
	const free = (x: number, z: number) =>
		offRoad(x, z) &&
		!housed(x, z) &&
		!walled(x, z) &&
		!dug(x, z) &&
		!underChurch(x, z) &&
		(Math.abs(x - paving.x) > paving.halfX || Math.abs(z - paving.z) > paving.halfZ) &&
		inland(x, z) > 7 &&
		harbourShare(x, z) < 0.05 &&
		beachShare(x, z) < 0.12 &&
		!lawns.some((lawn) => lawn.where(x, z));
	const planted = plantedGround();
	const height = (x: number, z: number) => planted(x, z, drawnGround(x, z));
	const ground = { height, free };
	const near = insideHouses(HOUSE_LOTS, WALL_LEE);
	const lee = (x: number, z: number) =>
		near(x, z) ||
		[WALL_LEE, -WALL_LEE].some((off) => underChurch(x + off, z) || underChurch(x, z + off));
	// The banks around the church stand beside the square, where visitors walk, so they grow thicker.
	const close = { ...CHURCH_AT, radius: CHURCH_BANKS };
	const beside = (x: number, z: number) => Math.hypot(x - close.x, z - close.z) < close.radius;
	const outer = bankGrowth(
		{ ...TOWN, radius: TOWN.radius + BANK_MARGIN },
		{ ...ground, lee, free: (x, z) => !beside(x, z) && free(x, z) },
		footpath,
	);
	const inner = bankGrowth(close, { ...ground, lee }, footpath, CHURCH_BANK_STEP, POSIES);
	const banks = {
		tufts: [...outer.tufts, ...inner.tufts],
		grit: [...outer.grit, ...inner.grit],
		stones: [...outer.stones, ...inner.stones],
		leaves: [...outer.leaves, ...inner.leaves],
		flowers: [...outer.flowers, ...inner.flowers],
		blooms: inner.blooms,
		shrubs: [...outer.shrubs, ...inner.shrubs],
	};
	const foot = wallFoot(HOUSE_LOTS, drawnGround, offRoad);
	const edge = pavingEdge(paving, ground, squareStoneHeight);
	return {
		...banks,
		grassy: (x, z) => free(x, z) && footpath(x, z) < 0.15 + 0.5 * placeShare(x, z, 91),
		tufts: [...foot.tufts, ...edge.tufts, ...banks.tufts],
		grit: [...foot.grit, ...edge.grit, ...banks.grit],
		leaves: [...foot.leaves, ...banks.leaves],
		rows: [
			...gardenPlants(townGardens(), facedGround),
			...gardenRows(
				{ ...TOWN, radius: TOWN.radius + GARDEN_MARGIN },
				height,
				// In the town the rows grow in the houses' own gardens.
				(x, z) =>
					Math.hypot(x - TOWN.x, z - TOWN.z) > TOWN.radius &&
					free(x, z) &&
					slopeAt(x, z) < GARDEN_SLOPE &&
					canopyAt(x, z) < 0.5,
			),
		],
	};
}

/** How far the wrack lies over the sand, so that it stays on top of people's tracks, in meters. */
const WRACK_LIFT = 0.045;
/** The meters in from the still water where the waves leave what they carry, and the band's width. */
const WRACK_LINE = 9.5;
const WRACK_WIDE = 2.6;
/** The distance between two places on the sand that may hold weed or shells, in meters. */
const WRACK_STEP = 0.55;

/** What the sea leaves on the beach: dry weed in a broken line along the shore, and bits of shell. */
function beachWrack(): { weed: FloorSpot[]; shells: FloorSpot[] } {
	const next = random(4703);
	const weed: FloorSpot[] = [];
	const shells: FloorSpot[] = [];
	const reach = BAY.radius + 45;
	for (let x = BAY.x - reach; x < BAY.x + reach; x += WRACK_STEP)
		for (let z = BAY.z - reach; z < BAY.z + reach; z += WRACK_STEP) {
			const [grows, lies, size, tone] = [next(), next(), next(), next()];
			const away = Math.hypot(x - BAY.x, z - BAY.z);
			if (away < BAY.radius - 25 || away > reach || beachShare(x, z) < 0.6) continue;
			const d = inland(x, z);
			if (d < 2 || d > 30) continue;
			const [px, pz] = [x + (size - 0.5) * WRACK_STEP, z + (tone - 0.5) * WRACK_STEP];
			const y = drawnGround(px, pz);
			// The line wanders, and the weed gathers in heaps along it with bare sand between them.
			const line = WRACK_LINE + 3 * floorNoise.fbm2(x * 0.045, z * 0.045, 2);
			const heap = Math.max(0, 0.35 + 2.2 * floorNoise.fbm2(x * 0.16 + 40, z * 0.16, 2));
			const near = Math.max(0, 1 - Math.abs(d - line) / WRACK_WIDE);
			if (grows < near * near * heap)
				weed.push({
					x: px,
					y: y + WRACK_LIFT - 0.01,
					z: pz,
					turn: tone * 6.3,
					scale: 0.45 + size * 0.5,
					tint: [0.15 + tone * 0.09, 0.105 + tone * 0.055, 0.05 + tone * 0.02],
				});
			if (lies < 0.012 + 0.16 * near)
				shells.push({
					x: px,
					y: y + WRACK_LIFT,
					z: pz,
					turn: tone * 6.3,
					scale: 0.7 + size * 0.6,
					tint: [0.82, 0.76, 0.66],
				});
		}
	return { weed, shells };
}

const floorNoise = new Noise(4711);

/**
 * The forest floor's plants: low scrub and fallen litter. The scrub holds the shade of a closed
 * wood and thins out into the open, and the litter lies everywhere that is not worked ground,
 * thicker under a crown. The spots come from one fixed seed, so every load stands the same ones,
 * and the plan's own spots are not moved. They are placed at their first read.
 */
interface Floor {
	readonly undergrowth: readonly Omit<FloorSpot, 'tint'>[];
	readonly litter: readonly FloorSpot[];
}
let floor: Floor | undefined;
const floorSpots = (): Floor => (floor ??= placeFloor());

/** Places the forest floor's plants. */
function placeFloor(): Floor {
	const next = random(4801);
	const held = onHouse();
	const planted = plantedGround();
	const walled = besideRoadWall();
	const onWall = onRetainingWall();
	const undergrowth: Omit<FloorSpot, 'tint'>[] = [];
	const litter: FloorSpot[] = [];
	const parks = parkPlans();
	const inPark = (px: number, pz: number) =>
		parks.some(({ x, z, shape }) => Math.hypot(px - x, pz - z) < shape(Math.atan2(pz - z, px - x)));
	for (let x = -430; x <= 430; x += FLOOR_CELL)
		for (let z = -400; z <= 400; z += FLOOR_CELL) {
			const px = x + (next() - 0.5) * FLOOR_CELL * 0.8;
			const pz = z + (next() - 0.5) * FLOOR_CELL * 0.8;
			const [bush, leaf, size, turn] = [next(), next(), next(), next()];
			if (inland(px, pz) < 7 || beachShare(px, pz) > 0.12) continue;
			const toRoad = roadEdge(px, pz);
			if (toRoad > -ROAD_LEAVES && toRoad < ROAD_LEAVES && leaf < 0.28 + 0.7 * canopyAt(px, pz)) {
				// Leaves blow off the asphalt and gather along its edge.
				litter.push({
					x: px,
					y: drawnGround(px, pz) + 0.004,
					z: pz,
					turn: turn * 6.3,
					scale: 0.45 + size * 0.45,
					tint: leafTint(turn),
				});
			}
			if (toRoad < 1.6 || slopeAt(px, pz) > 1.6) continue;
			if (inCore(px, pz) || held(px, pz) || inPark(px, pz)) continue;
			const shade = canopyAt(px, pz);
			// The golf course's mown turf keeps clear, and its rough and its woods take the floor.
			if (golfShare(px, pz) > 0.02 && shade < 0.25) continue;
			const y = planted(px, pz, groundHeight(px, pz));
			// Fallen leaves and twigs lie under every crown and across the open ground between them.
			if (leaf < 0.24 + 0.66 * shade)
				litter.push({
					x: px,
					y: y - 0.03,
					z: pz,
					turn: turn * 6.3,
					scale: 0.7 + size * 0.7,
					tint: leafTint(turn),
				});
			// Low scrub grows in the shade of a closed wood, and only a stray clump shows in the open.
			if (
				shade > FLOOR_SHADE &&
				bush < 0.12 + 0.85 * Math.min(1, (shade - FLOOR_SHADE) / 0.5) &&
				!walled(px, pz, BUSH_ROOM) &&
				!onWall(px, pz, BUSH_ROOM)
			)
				undergrowth.push({
					x: px,
					y: y - 0.06,
					z: pz,
					turn: turn * 6.3,
					scale: 0.45 + size * 0.5,
				});
		}
	return { undergrowth, litter };
}

/** The ribbons of a tangle of dried seaweed, the lengths that each bends over, and its reach in meters. */
const WEED_RIBBONS = 34;
const WEED_BENDS = 3;
const WEED_REACH = 0.36;

/** A tangle of dried seaweed: thin ribbons that curl over each other, thickest at its middle. */
function driedWeed(): Build {
	const b = build();
	const next = random(577);
	for (let k = 0; k < WEED_RIBBONS; k++) {
		const [a, r] = [next() * Math.PI * 2, next() * WEED_REACH];
		let [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
		// The ribbons lie along the line that the waves left, with a turn of their own.
		let way = (next() - 0.5) * 2.2 + (next() < 0.5 ? Math.PI : 0);
		const [curl, step, wide] = [(next() - 0.5) * 1.5, 0.04 + next() * 0.05, 0.004 + next() * 0.007];
		const top = 0.012 + 0.05 * (1 - r / WEED_REACH) * next();
		const tone = 0.45 + next() * 0.75;
		const color: Color = [tone, tone * 0.94, tone * 0.86];
		for (let bend = 0; bend < WEED_BENDS; bend++) {
			const [from, to] = [bend, bend + 1].map(
				(at) => 0.006 + top * Math.sin((at / WEED_BENDS) * Math.PI),
			) as [number, number];
			const [ux, uz] = [Math.cos(way) * step, Math.sin(way) * step];
			const half = bend === WEED_BENDS - 1 ? wide * 0.4 : wide;
			const [vx, vz] = [-Math.sin(way), Math.cos(way)];
			quad(
				b,
				[x - vx * wide, from, z - vz * wide],
				[x + vx * wide, from + wide * 0.6, z + vz * wide],
				[x + ux + vx * half, to + half * 0.6, z + uz + vz * half],
				[x + ux - vx * half, to, z + uz - vz * half],
				color,
			);
			x += ux;
			z += uz;
			way += curl;
		}
	}
	return b;
}

/**
 * A patch of fallen leaves and twigs, a few tens of centimeters across, lying a hair above the
 * ground. Its color comes from its instance.
 */
function leafLitter(): Build {
	const b = build();
	const next = random(571);
	for (let k = 0; k < 9; k++) {
		const a = next() * Math.PI * 2;
		const r = Math.sqrt(next()) * 0.34;
		const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
		const s = 0.05 + next() * 0.09;
		const turn = next() * Math.PI * 2;
		const [ux, uz] = [Math.cos(turn) * s, Math.sin(turn) * s];
		const [vx, vz] = [-Math.sin(turn) * s * 0.55, Math.cos(turn) * s * 0.55];
		const y = 0.012 + next() * 0.02;
		const tone = 0.62 + next() * 0.55;
		const color: Color = [tone, tone, tone];
		quad(
			b,
			[x - ux, y, z - uz],
			[x + vx, y + 0.012, z + vz],
			[x + ux, y, z + uz],
			[x - vx, y + 0.012, z - vz],
			color,
		);
	}
	// A twig lies among the leaves, paler than they are.
	for (let k = 0; k < 2; k++) {
		const [x, z] = [(next() - 0.5) * 0.5, (next() - 0.5) * 0.5];
		const turn = next() * Math.PI * 2;
		const length = 0.16 + next() * 0.2;
		const [ux, uz] = [Math.cos(turn) * length, Math.sin(turn) * length];
		const [vx, vz] = [-Math.sin(turn) * 0.015, Math.cos(turn) * 0.015];
		quad(
			b,
			[x - ux - vx, 0.03, z - uz - vz],
			[x + ux - vx, 0.03, z + uz - vz],
			[x + ux + vx, 0.034, z + uz + vz],
			[x - ux + vx, 0.034, z - uz + vz],
			[0.9, 0.85, 0.75],
		);
	}
	return b;
}

/** The needles of a patch of pine litter, and the patch's reach in meters. */
const NEEDLES = 90;
const NEEDLE_REACH = 0.42;

/** A patch of fallen pine needles: thin straws in pairs that lie across each other. */
function needleLitter(): Build {
	const b = build();
	const next = random(587);
	for (let k = 0; k < NEEDLES; k++) {
		const [a, r] = [next() * Math.PI * 2, Math.sqrt(next()) * NEEDLE_REACH];
		const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
		const [way, long] = [next() * Math.PI * 2, 0.07 + next() * 0.08];
		const y = 0.032 + next() * 0.022;
		const tone = 0.55 + next() * 0.75;
		const color: Color = [tone, tone * 0.96, tone * 0.9];
		// The two needles of a pair part from one root.
		for (const part of [way, way + 0.18 + 0.3 * next()]) {
			const [ux, uz] = [Math.cos(part) * long, Math.sin(part) * long];
			triangle(
				b,
				[x - uz * 0.028, y, z + ux * 0.028],
				[x + uz * 0.028, y + 0.002, z - ux * 0.028],
				[x + ux, y + (next() - 0.5) * 0.02, z + uz],
				color,
			);
		}
	}
	return b;
}

/** The patches of needles under a pine's crown at a scale of 1, and the bed's reach in meters. */
const NEEDLE_PATCHES = 70;
const NEEDLE_BED = 5.2;

/** Where the pines' needles lie: thick around each trunk, thinner toward the crown's rim. */
function needleBeds(): FloorSpot[] {
	const held = onHouse();
	const planted = plantedGround();
	const beds: FloorSpot[] = [];
	for (const pine of treeSpots()) {
		if (pine.kind !== UMBRELLA) continue;
		for (let k = 0; k < NEEDLE_PATCHES; k++) {
			const own = (channel: number) => placeShare(pine.x + k * 0.37, pine.z, 180 + channel);
			const [way, out] = [k * 2.399963, NEEDLE_BED * pine.scale * own(1) ** 0.75];
			const [x, z] = [pine.x + Math.cos(way) * out, pine.z + Math.sin(way) * out];
			if (roadEdge(x, z) < 0.6 || held(x, z) || inWater(x, z) || slopeAt(x, z) > 1.6) continue;
			const tone = 0.8 + 0.5 * own(2);
			beds.push({
				x,
				y: planted(x, z, groundHeight(x, z)) - 0.02,
				z,
				turn: own(3) * 6.3,
				scale: 0.9 + 0.6 * own(4),
				tint: [0.27 * tone, 0.155 * tone, 0.075 * tone],
			});
		}
	}
	return beds;
}

/** The share of the light that shines through a blade of straw and a petal. */
const THIN_LEAF = 0.4;
/**
 * The colors that dry straw and a poppy's petals give the light that shines through them. The tint of
 * a plant's row multiplies them, and a tuft of straw takes its whole color from there.
 */
const STRAW_GLOW = '#ffffff';
const POPPY_GLOW = '#b8301a';

/** Stands a batch of the floor's spots, at the preset's share and draw reach, with plainer levels. */
function standFloor(
	ctx: SketchContext,
	mesh: Build,
	spots: readonly FloorSpot[],
	fit: PresetFit,
	share: PerPreset,
	reach: PerPreset,
	castShadows: boolean,
	levels: readonly { mesh: Build; error: number }[] = [],
	/** The color of the light that shines through thin leaves, in sRGB, for a plant that has them. */
	glow?: string,
): void {
	const kept = inOrder(fit.thin(spots, share));
	if (kept.length === 0) return;
	const near = ctx.geometry.fromArrays(finish(mesh));
	if (levels.length > 0)
		near.setLevels(
			levels.map(({ mesh, error }) => ({ mesh: ctx.geometry.fromArrays(finish(mesh)), error })),
		);
	const batch = ctx.scene.createInstances(near, kept.length, {
		material: ctx.materials.standard({
			vertexColors: true,
			roughness: 1,
			doubleSided: true,
			...(glow && { diffuseTransmission: THIN_LEAF, diffuseTransmissionColor: glow }),
		}),
		colors: true,
		castShadows,
		receiveShadows: true,
	});
	const [turn, lean] = [quat.create(), quat.create()];
	kept.forEach((spot, k) => {
		batch.positions.set([spot.x, spot.y, spot.z], k * 3);
		quat.fromEuler(turn, 0, spot.turn, 0);
		if (spot.lean) {
			quat.fromEuler(lean, Math.atan(spot.lean[1]), 0, -Math.atan(spot.lean[0]));
			quat.multiply(turn, lean, turn);
		}
		batch.rotations.set(turn, k * 4);
		// Scrub and litter spread wider than they rise, as low growth on a floor does.
		batch.scales.set([spot.scale * 1.15, spot.scale, spot.scale * 1.15], k * 3);
		batch.colors?.set([...spot.tint, 1], k * 4);
	});
	batch.markDirty();
	fit.rows(batch, kept, share);
	fit.reach(batch, reach);
	unmirrored(batch);
}

/** One pad of a lawn's plants: its place, the lawn that it lies on, and its color. */
interface Pad {
	readonly x: number;
	readonly z: number;
	readonly lawn: ReturnType<typeof parkLawns>[number];
	readonly color: readonly [number, number, number];
}

/** Lays pads of one shape over the parks' lawns, each tilted to the ground that it covers. */
function standPads(
	ctx: SketchContext,
	sway: Sway,
	pads: readonly Pad[],
	shape: (level: number) => Build,
	errors: readonly number[],
	fit: PresetFit,
	reach: PerPreset,
): void {
	const [near, ...plainer] = errors.map((_, level) =>
		ctx.geometry.fromArrays(packTurf(shape(level))),
	) as [MeshGeometry, ...MeshGeometry[]];
	// A level's error counts in the mesh's own units.
	near.setLevels(
		plainer.map((mesh, k) => ({ mesh, error: (errors[k + 1] as number) / TURF_SCALE })),
	);
	const batch = ctx.scene.createInstances(near, pads.length, {
		material: sway.material({
			weight: 'uv1',
			sway: 0.0016,
			stiffness: 1.6,
			spring: 1.6,
			roughness: 0.8,
		}),
		colors: true,
		castShadows: false,
		receiveShadows: true,
	});
	const [turn, lean] = [quat.create(), quat.create()];
	const corner = vec3.create();
	pads.forEach(({ x, z, lawn, color: [red, green, blue] }, k) => {
		const slope = (dx: number, dz: number) =>
			(lawn.height(x + dx, z + dz) - lawn.height(x - dx, z - dz)) / TURF_STEP;
		const [sx, sz] = [slope(TURF_STEP / 2, 0), slope(0, TURF_STEP / 2)];
		quat.fromEuler(turn, 0, placeShare(x, z, 171) * Math.PI * 2, 0);
		quat.fromEuler(lean, Math.atan(sz), 0, -Math.atan(sx));
		quat.multiply(turn, lean, turn);
		// The mesh counts its places from the pad's corner, so the copy stands at the turned corner.
		vec3.transformQuat(corner, [TURF_CORNER, 0, TURF_CORNER], turn);
		batch.positions.set([x + corner[0], lawn.height(x, z) + corner[1], z + corner[2]], k * 3);
		batch.rotations.set(turn, k * 4);
		const tall = 0.8 + 0.4 * placeShare(x, z, 172);
		batch.scales.set([TURF_SCALE, TURF_SCALE * tall, TURF_SCALE], k * 3);
		batch.colors?.set(
			[red * TURF_BRIGHTEST, green * TURF_BRIGHTEST, blue * TURF_BRIGHTEST, 1],
			k * 4,
		);
	});
	batch.markDirty();
	fit.reach(batch, reach);
	unmirrored(batch);
}

/** Where a lawn's daisies grow. */
const drifts = new Noise(83);

/** Covers the parks' lawns with short blades, and scatters patches of long ones with daisies on them. */
function standTurf(ctx: SketchContext, sway: Sway, fit: PresetFit): void {
	const [short, wild]: [Pad[], Pad[]] = [[], []];
	for (const lawn of parkLawns()) {
		const cells = Math.ceil(lawn.size / 2 / TURF_STEP);
		for (let row = -cells; row <= cells; row++)
			for (let column = -cells; column <= cells; column++) {
				const x = lawn.x + (column + (row % 2 === 0 ? 0 : 0.5)) * TURF_STEP;
				const z = lawn.z + row * TURF_STEP;
				if (!lawn.where(x, z)) continue;
				short.push({ x, z, lawn, color: lawn.color(x, z) });
				// The daisies grow in loose drifts, thick in the middle and single at the rim.
				const drift = drifts.fbm2(x * 0.16, z * 0.16, 2);
				if (placeShare(x, z, 173) > 0.03 + 0.5 * math.smoothstep(drift, 0.02, 0.3)) continue;
				const [dx, dz] = [placeShare(x, z, 174) - 0.5, placeShare(x, z, 175) - 0.5];
				const light = 0.8 + 0.2 * placeShare(x, z, 176);
				wild.push({
					x: x + dx * TURF_STEP,
					z: z + dz * TURF_STEP,
					lawn,
					color: [light, light, light],
				});
			}
	}
	standPads(ctx, sway, short, turf, TURF_ERRORS, fit, (preset) => TURF_REACH[preset]);
	standPads(
		ctx,
		sway,
		wild,
		daisies,
		DAISY_ERRORS,
		fit,
		(preset) => TURF_REACH[preset] * DAISY_SHOWS,
	);
}

/**
 * How far each part's freest tips move in a wind of one meter a second, in meters, how stiff it is
 * near its root, and how far its leaves flutter. The wood and the leaves share the bend, so the
 * leaves stay on their twigs, and the leaves flutter on top. The leaves are matte: one card stands
 * for many leaves that face every way, and a sheen would light it as one large pale leaf.
 */
const SWAY: Record<PlantKind, SwayLook> = {
	cypress: { sway: 0.014, stiffness: 2, rustle: 0.018, roughness: 1 },
	'stone-pine': { sway: 0.025, stiffness: 2, rustle: 0.03, roughness: 1 },
	olive: { sway: 0.02, stiffness: 2, rustle: 0.03, roughness: 1 },
	'holm-oak': { sway: 0.016, stiffness: 2, rustle: 0.02, roughness: 1 },
	oleander: { sway: 0.015, stiffness: 1.5, rustle: 0.02 },
};

/** How a plant's leaves move, and the light that comes through them. */
const leafLook = (kind: PlantKind): SwayLook => ({ ...SWAY[kind], translucency: LEAF_LIGHT[kind] });

/** The old trees' size for each unit of the plan's scale, which gives them a square's height. */
const OLD_TREE_SIZE = 1.28;
/** The town's share of the ground at a place, from which its shrubs are the yards' own. */
const TOWN_YARDS = 0.15;
/** How far from the square's middle the old trees stand, in meters. */
const OLD_TREE_REACH = 45;
/** How far the soil of a bed lies over the paving that the plan stands its trees on, in meters. */
const BED_SOIL = 0.5;
/** How the old trees' wood and leaves move, and the light that comes through their leaves. */
const OLD_TREE = {
	wood: { sway: 0.01, stiffness: 2.4, rustle: 0, roughness: 1, perSize: true },
	leaves: {
		sway: 0.01,
		stiffness: 2.4,
		rustle: 0.018,
		perSize: true,
		translucency: LEAF_LIGHT['holm-oak'],
	},
} as const satisfies Record<string, SwayLook>;

/** Whether a tree stands in one of the square's beds, over the paving. */
const inBed = ({ x, z }: TreeSpot): boolean =>
	Math.abs(x - SQUARE.x) < SQUARE.hx && Math.abs(z - SQUARE.z) < SQUARE.hz;

/** Whether a tree of the plan stands in the square or beside it, where the old trees grow. */
const inSquare = ({ x, z }: TreeSpot): boolean =>
	Math.hypot(x - SQUARE.x, z - SQUARE.z) < OLD_TREE_REACH;

/**
 * The trees that also grow as wild scrub, how deep a bush of the tree's full size stands in the ground
 * in meters, and which of the scrub's places each one takes. The ground meets a crown a little under
 * its widest part, so the bush spreads from the soil as a low dome with no gap under it.
 */
const SCRUB: readonly (readonly [Species, number, (share: number) => boolean])[] = [
	['holm-oak', 4.7, (share) => share < SCRUB_OAK],
	['olive', 3.3, (share) => share >= SCRUB_OAK],
];
/** The share of the scrub that is dark oak; the rest is gray wild olive. */
const SCRUB_OAK = 0.62;
/** A bush's size as its tree, for each unit of the plan's shrub scale. */
const SCRUB_SIZE = 0.26;

/** A shrub of the plan as a stand. Its turn comes from its number, since the plan gives it none. */
const bushStand = (
	{ x, y, z, scale, from }: { x: number; y: number; z: number; scale: number } & Thinned,
	k: number,
): PlantStand => ({ x, y, z, from, yaw: Math.imul(k + 1, 2654435761) / 683565275, size: scale });

/** A bush's stand as the low cushion that its tree grows to under browsing, sunk into the ground. */
const cushion =
	(sunk: number) =>
	(spot: PlantStand): PlantStand => {
		const size = SCRUB_SIZE * spot.size;
		const own = (channel: number) => placeShare(spot.x, spot.z, channel);
		return {
			...spot,
			y: spot.y - (sunk + 1.2 * own(211)) * size,
			size,
			// Goats and the wind shape each bush apart, so no two show the same round outline.
			width: 0.9 + 0.7 * own(212),
			lean: 0.28 * own(213),
		};
	};

/** Whether a shrub grows among the town's houses, where a visitor walks past it. */
const inTown = ({ x, z }: { x: number; z: number }): boolean => townShare(x, z) >= TOWN_YARDS;

/** A cypress's foliage: upward sprays of darker and paler green, near white, which its colors tint. */
function spireMap({ textures }: SketchContext) {
	const size = 512;
	const noise = new Noise(211);
	const data = new Uint8Array(size * size * 4);
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++) {
			const [u, v] = [i / size, j / size];
			const sprays = noise.fbm2(u * 32, v * 24, 3, 32) + 0.5 * noise.fbm2(u * 90, v * 80, 2, 90);
			const tone = 150 + Math.min(105, Math.max(-110, sprays * 170));
			const at = (j * size + i) * 4;
			data[at] = data[at + 1] = data[at + 2] = tone;
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** Writes each row's place, turn and size into a batch of meshes. */
function fill(batch: InstanceBatch, spots: readonly TreeSpot[]): void {
	const turn = quat.create();
	spots.forEach((spot, k) => {
		batch.positions.set([spot.x, spot.y, spot.z], k * 3);
		quat.fromEuler(turn, 0, spot.turn, 0);
		batch.rotations.set(turn, k * 4);
		batch.scales.set([spot.scale, spot.scale, spot.scale], k * 3);
	});
	batch.markDirty();
}

/** One hand-over group of a plant's stands: its own copies, and the distance at which they swap. */
export interface HandOverGroup<T> {
	readonly stands: readonly T[];
	readonly switchDistance: number;
}

/**
 * A plant's stands split into hand-over groups, by their order in the plan, each with its own switch
 * distance. Every stand lies in exactly one group, so each group's batches hold their own copies and
 * no copy is stood twice. Groups that a plant has too few stands to fill are left out.
 */
export function handOverGroups<T>(stands: readonly T[], handOver: number): HandOverGroup<T>[] {
	const switches = handOverSwitches(handOver);
	const groups: { stands: T[]; switchDistance: number }[] = switches.map((switchDistance) => ({
		stands: [],
		switchDistance,
	}));
	stands.forEach((stand, k) => {
		groups[k % groups.length]?.stands.push(stand);
	});
	return groups.filter((group) => group.stands.length > 0);
}

/** The median of a plant's stand sizes: the copy that stands for the plant at its hand-over. */
function typicalSize(stands: readonly Pick<Stand, 'size'>[]): number {
	const sizes = stands.map((stand) => stand.size).sort((a, b) => a - b);
	return sizes[sizes.length >> 1] as number;
}

/**
 * The distance at which a plant hands its meshes over to its card: where a copy of the plant's
 * typical size stands {@link CARD_HAND_OVER_PIXELS} pixels tall, counted as the engine counts leaf
 * cards.
 */
export function cardHandOver(
	ctx: Parameters<typeof viewRows>[0],
	camera: Pick<PerspectiveCamera, 'fov'>,
	card: Pick<PlantCard, 'size'>,
	stands: readonly Pick<Stand, 'size'>[],
	pixels: number,
): number {
	return handOverDistance({
		height: card.size[1] * typicalSize(stands),
		pixels,
		fov: camera.fov,
		renderHeight: viewRows(ctx),
	});
}

/** The trees that stand at a preset's share, and the far canopy, with the wall's share left out. */
interface TreeStands {
	readonly kept: readonly TreeSpot[];
	readonly fills: readonly TreeSpot[];
}

/** True for a tree in one of the square's stone beds. */
const bedded = (spot: TreeSpot): boolean => spot.kind === OAK && inBed(spot);

/**
 * The plan's trees that stand at a share of them. The trees in the square's stone beds always do,
 * since an empty bed reads as a fault.
 */
export function treesAtShare(share: number): TreeSpot[] {
	const spots = treeSpots();
	return [...spots.filter(bedded), ...standing(spots, share).filter((spot) => !bedded(spot))];
}

/** The trees that stand at a share of the plan, and the far canopy, with the wall's share left out. */
function treeStands(share: number): TreeStands {
	const clear = clearOfWalls();
	return { kept: clear(treesAtShare(share)), fills: clear(standing(fillSpots(), share)) };
}

/** Places the code spires of a list of spots, for an island whose cypress model did not load. */
function placeCypresses(
	ctx: SketchContext,
	kept: readonly TreeSpot[],
	fills: readonly TreeSpot[],
): void {
	const preset = ctx.quality.preset;
	const spires = kept.filter((spot) => spot.kind === CYPRESS);
	// The far canopy's cypresses stand only as the plainest spires, past the near trees.
	const farSpires = fills.filter((spot) => spot.kind === CYPRESS);
	if (spires.length === 0 && farSpires.length === 0) return;
	const mesh = ctx.geometry.fromArrays(finish(cypress(14, 18)));
	mesh.setLevels([
		{ mesh: ctx.geometry.fromArrays(finish(cypress(8, 8))), error: 0.03 },
		{ mesh: ctx.geometry.fromArrays(finish(cypress(5, 4))), error: 0.14 },
	]);
	const foliage = spireMap(ctx);
	const material = ctx.materials.standard({ map: foliage, vertexColors: true, roughness: 0.95 });
	if (spires.length > 0) {
		const batch = ctx.scene.createInstances(mesh, spires.length, {
			material,
			colors: true,
			castShadows: true,
			receiveShadows: true,
		});
		fill(batch, spires);
		markPlant(batch);
	}
	if (farSpires.length > 0) {
		const plain = ctx.geometry.fromArrays(finish(cypress(5, 4)));
		const far = ctx.scene.createInstances(plain, farSpires.length, {
			material,
			colors: true,
			castShadows: false,
			receiveShadows: true,
		});
		fill(far, farSpires);
		far.setDrawRange(FAR_SPIRES[preset], FILL_REACH);
		markPlant(far);
	}
}

/**
 * The island's one wind field, which the trees, the lawns and the pools' water all read. A page
 * shares it so that a gust moves every reader with the same air.
 */
export function createIslandWind(ctx: SketchContext, camera: Camera): Wind {
	return createWind(ctx, { camera, box: WIND_BOX, grid: WIND_GRID });
}

/** How much slimmer across one side the slimmest cypress is than the model, as a share. */
const SPIRE_SLIMMER = 0.24;

/**
 * The far cards of one plant: the engine's impostor batch, one card for each stand, at the plant's
 * card size. The cards stand on their feet, turned and scaled as their stands say, and need no
 * per-frame call: the material reads the eye and lights each card from the normals the bake stored.
 */
function standCards(
	ctx: SketchContext,
	kind: PlantKind,
	card: PlantCard,
	stands: readonly Stand[],
	castShadows: boolean,
): ImpostorBatch {
	const positions = new Float32Array(stands.length * 3);
	const turns = new Float32Array(stands.length);
	stands.forEach((stand, row) => {
		positions[row * 3] = stand.x;
		positions[row * 3 + 1] = stand.y;
		positions[row * 3 + 2] = stand.z;
		turns[row] = stand.yaw;
	});
	const cards = createImpostors(ctx, {
		color: card.color,
		surface: card.surface,
		atlas: card.atlas,
		positions,
		turn: turns,
		size: card.size,
		room: card.room,
		depth: card.depth,
		offset: card.offset,
		roughness: kind === 'oleander' ? card.roughness : 1,
		leafLight: card.leafLight,
		castShadows,
		receiveShadows: true,
	});
	stands.forEach((stand, row) => {
		// A card faces the eye, so it takes the middle of its tree's narrow side and its full one.
		cards.batch.scales[row * 3] = card.size[0] * stand.size * (0.5 + 0.5 * (stand.width ?? 1));
		cards.batch.scales[row * 3 + 1] = card.size[1] * stand.size;
		cards.batch.scales[row * 3 + 2] = 1;
	});
	cards.markDirty();
	markPlant(cards.batch);
	return cards;
}

/** The island's plants once they stand. */
export interface GrownTrees {
	update(): void;
	readonly wind: Wind;
	/** The first error that left a kind of plant out or in a plainer form, if any did. */
	readonly failure: unknown;
}

/**
 * Grows the island's trees for the preset, and returns the call that moves them in the wind. A
 * page that passes its own wind field steps it itself, once for every reader. With `pace`, the trees,
 * the shrubs, the ground's litter and the grass wait for their turns. The parts of `without` stay hidden.
 */
export async function createTrees(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	{
		wind: shared,
		load,
		pace = atOnce,
		without = new Set(),
	}: { wind?: Wind; load?: LoadGltfOptions; pace?: Pace; without?: ReadonlySet<Part> } = {},
): Promise<GrownTrees> {
	const woods = contextOf(ctx, 'trees', without);
	const bushes = contextOf(ctx, 'scrub', without);
	const field = contextOf(ctx, 'grass', without);
	const tier = ctx.quality.governor.lowest;
	const fit = createPresetFit(ctx, { tierShare: TIER_PLANTING });
	const { kept, fills } = treeStands(
		buildShare(treeShare, ctx.quality.preset, fit.holds, TIER_PLANTING, tier),
	);
	const wind = shared ?? createIslandWind(ctx, camera);
	const ownWind = shared === undefined;
	const sway = createSway(ctx, { wind });
	// A distance band that fades discards pixels in a screen-door pattern, and past a thinning
	// crown those holes show the card, which is flat where the mesh's leaves are not, so the holes
	// read as dots. The hand-over already stands each card at full coverage before its mesh goes,
	// so a cut at once hides the swap. The island's draw ranges are the trees', their cards and the
	// lawns, and a lawn is smaller than the reach, so no other view pays for the cut.
	const noBandFade = () => {
		if (ctx.quality.settings.lodFade) void ctx.quality.set({ lodFade: false });
	};
	noBandFade();
	ctx.quality.onChange(noBandFade);
	let failure: unknown;
	/** The trees' meshes and their far cards. */
	const crowns: InstanceBatch[] = [];
	/** Says which plants stand plainer, and keeps the first error for the caller. */
	const missed = (what: string, error: unknown): undefined => {
		console.error(`island: ${what}`, error);
		failure ??= error;
	};
	const [{ species, cypress: cypressModel, paleOleander }, shadeTree, vines] = await Promise.all([
		loadPlants(ctx, load),
		loadShadeTree(ctx, load).catch((error: unknown) =>
			missed('the square keeps its forest oaks, since its old trees failed', error),
		),
		loadVines(ctx, load).catch((error: unknown) =>
			missed('the houses stand without their climbing plants', error),
		),
	]);
	/**
	 * Stands one plant: its wood and leaves as near meshes that sway, and its card for every copy
	 * past the hand-over distance.
	 */
	const plant = (
		at: SketchContext,
		kind: PlantKind,
		model: Plant,
		grown: readonly PlantStand[],
	) => {
		if (grown.length === 0) return;
		const { wood, leaves, card } = model;
		// The plants' file carries the wood's errors written by hand, so each of its levels would
		// hand over through a dithered band, which shows on a trunk as a stipple. The levels differ
		// by less than a pixel where they switch, so the wood cuts between them at once.
		const woodLevels = wood.mesh.levels.map((level) => ({ ...level, fade: false }));
		if (woodLevels.length > 0)
			fit.each(
				(preset) => Math.min(LEVELS_DRAWN[preset], woodLevels.length),
				(count) => wood.mesh.setLevels(woodLevels.slice(0, count), { fade: false }),
			);
		// The wood bends with its leaves but has none to flutter, and its bark's own map gives its
		// roughness.
		const bark = { ...SWAY[kind], rustle: 0, roughness: 1 };
		const woodMaterial = swayingPart(sway, wood, bark, false);
		const leavesMaterial = swayingPart(sway, leaves, leafLook(kind), true);
		// The cards stand behind every group, at full coverage before the earliest switch. Each
		// group's own wood and leaves draw only to its own switch, so a frame takes one group's
		// cards rather than every tree of the species at once.
		const stands = inOrder(grown);
		const cards = standCards(at, kind, card, stands, false).batch;
		crowns.push(cards);
		fit.rows(cards, stands, treeShare);
		const pixels =
			(kind === 'cypress' ? SPIRE_HAND_OVER_PIXELS : CARD_HAND_OVER_PIXELS) *
			(tier ? TIER_HAND_OVER : 1);
		const groups = handOverGroups(grown, cardHandOver(ctx, camera, card, grown, pixels));
		for (const group of groups) {
			const own = inOrder(group.stands);
			for (const [part, material] of [
				[wood, woodMaterial],
				[leaves, leavesMaterial],
			] as const) {
				const meshes = markPlant(standPart(at, part, own, material, false, true));
				crowns.push(meshes);
				fit.rows(meshes, own, treeShare);
				fit.drawn((zoom) => handOverMeshes(meshes, group.switchDistance * zoom));
			}
		}
		const earliest = groups[0]?.switchDistance;
		if (earliest === undefined) return;
		fit.drawn((zoom) => handOverCards(cards, earliest * zoom));
		// The shadows come from batches of their own, which only the sun sees: the real leaves close
		// to the camera, and the cards from there on.
		const reach = (zoom: number) => Math.min(LEAF_CASTER_REACH, earliest * zoom);
		for (const [part, material] of [
			[wood, woodMaterial],
			[leaves, leavesMaterial],
		] as const) {
			const casters = standPart(at, part, stands, material, true, true);
			casters.setLayers(CASTER_LAYER);
			fit.rows(casters, stands, treeShare);
			fit.drawn((zoom) => handOverMeshes(casters, reach(zoom) * CASTER_OVERLAP));
		}
		const casters = standCards(at, kind, card, stands, true).batch;
		casters.setLayers(CASTER_LAYER);
		fit.rows(casters, stands, treeShare);
		fit.drawn((zoom) => handOverCards(casters, reach(zoom)));
	};
	const held = plantedGround();
	const foot = plantFoot();
	const footed = <T extends { x: number; y: number; z: number; scale: number }>(spot: T): T => ({
		...spot,
		y: foot(spot.x, spot.z, BUSH_FOOT * spot.scale),
	});
	/** The plan's spots of one kind, as the stands of one model. */
	const standsOf = (kind: number): PlantStand[] =>
		[...kept, ...fills]
			.filter((spot) => spot.kind === kind && !(shadeTree && inSquare(spot)))
			.map((spot) => ({
				...spot,
				y: foot(spot.x, spot.z, FLARE * spot.scale),
				from: bedded(spot) ? 0 : standsFrom(spot),
				yaw: spot.turn,
				size: spot.scale,
			}));
	if (shadeTree) {
		const stands = kept
			.filter((spot) => spot.kind === OAK && inSquare(spot))
			.map((spot) => ({
				...spot,
				y: spot.y + (inBed(spot) ? BED_SOIL : 0),
				yaw: spot.turn,
				size: spot.scale * OLD_TREE_SIZE,
			}));
		for (const [part, look, cutout] of [
			[shadeTree.trunk, OLD_TREE.wood, false],
			[shadeTree.limbs, OLD_TREE.wood, false],
			[shadeTree.leaves, OLD_TREE.leaves, true],
		] as const)
			crowns.push(
				markPlant(
					standPart(woods, part, stands, swayingPart(sway, part, look, cutout), true, true),
				),
			);
	}
	// Each kind's kept trees and its far canopy are copies of one model, which hands every copy over
	// to its card with distance.
	for (const { kind, species: name } of KINDS) plant(woods, name, species[name], standsOf(kind));
	// The cypresses stand as their model at every distance, and as the code spires only while that
	// model is missing.
	if (cypressModel) {
		plant(
			woods,
			'cypress',
			cypressModel,
			// Some spires grow slimmer than others.
			standsOf(CYPRESS).map((stand) => ({
				...stand,
				width: 1 - SPIRE_SLIMMER * placeShare(stand.x, stand.z, 31),
			})),
		);
	} else placeCypresses(woods, kept, fills);
	await pace();
	const walled = besideRoadWall();
	const shrubs = fit
		.thin(shrubSpots(), treeShare)
		.filter(({ x, z, wild }) => !walled(x, z, wild ? SCRUB_ROOM : BUSH_ROOM))
		.map(footed);
	// The wild scrub is what the same trees grow to on poor ground that goats graze: low cushions of
	// dark oak, and gray wild olive among them. It also breaks the edges of the bare strips.
	const scrub: PlantStand[] = [
		...shrubs.filter((spot) => spot.wild),
		...fit
			.thin(edgeScrub(), treeShare)
			.filter(({ x, z }) => !walled(x, z, SCRUB_ROOM))
			.map(footed),
		...fit.thin(knobPlan().scrub, treeShare).map(footed),
		...[...wallEndScrub(), ...gardenFootScrub(), ...shelfScrub()].map(footed),
		...ledgeScrub(onRetainingWall()),
	].map(bushStand);
	for (const [name, sunk, grows] of SCRUB)
		plant(
			bushes,
			name,
			species[name],
			scrub.filter((spot) => grows(placeShare(spot.x, spot.z))).map(cushion(sunk)),
		);
	const town = townGrowth();
	if (vines) {
		const yards = [...shrubs.filter(inTown), ...fit.thin(town.shrubs, treeShare).map(footed)];
		standVines(bushes, sway, vines, vinePlaces(HOUSE_LOTS, yards, drawnGround), fit, treeShare);
	}
	// The bushes in flower stand where people planted them, by the houses and along the roads.
	const planted = shrubs.filter((spot) => !spot.wild);
	const hedges = parkPlans().flatMap((plan) => plan.hedges);
	const hedgeStands = (pale: boolean): Stand[] =>
		hedges
			.filter((shrub) => shrub.pale === pale)
			.map(({ scale, ...spot }): Stand => ({ ...spot, size: scale }));
	plant(bushes, 'oleander', species.oleander, [
		...planted.filter((spot) => !(vines && inTown(spot))).map(bushStand),
		...hedgeStands(false),
		...(paleOleander ? [] : hedgeStands(true)),
	]);
	// The few pale ones keep their mesh at every distance, so they need no card of their own.
	if (paleOleander) {
		const { wood } = species.oleander;
		const stem = swayingPart(sway, wood, { ...SWAY.oleander, rustle: 0, roughness: 1 }, false);
		const leaves = swayingPart(sway, paleOleander, leafLook('oleander'), true);
		unmirrored(standPart(bushes, wood, hedgeStands(true), stem, true, true));
		unmirrored(standPart(bushes, paleOleander, hedgeStands(true), leaves, true, true));
	}
	const share: PerPreset = (at) => FLOOR_SHARE[at];
	const reach: PerPreset = (at) => FLOOR_REACH[at];
	// The floor under the near woods: low scrub that holds the shade, and fallen litter beneath it.
	const low = fit.thin(floorSpots().undergrowth, share).map(footed).map(bushStand);
	for (const [name, sunk, grows] of SCRUB) {
		const part = species[name].leaves;
		const stands = inOrder(
			low.filter((spot) => grows(placeShare(spot.x, spot.z))).map(cushion(sunk)),
		);
		const leaves = swayingPart(sway, part, leafLook(name), true);
		const batch = unmirrored(standPart(bushes, part, stands, leaves, false, true));
		fit.rows(batch, stands, share);
		fit.reach(batch, reach);
	}
	await pace();
	standFloor(field, leafLitter(), floorSpots().litter, fit, share, reach, false);
	standFloor(field, needleLitter(), needleBeds(), fit, share, reach, false);
	const heaps = leafHeaps(roadEdge);
	standFloor(field, leafDrift(HEAP_LEAVES), heaps.thick, fit, every, reach, false, HEAP_LEVELS);
	standFloor(field, leafDrift(LOOSE_LEAVES), heaps.loose, fit, share, reach, false);
	standFloor(
		field,
		dryTuft(),
		town.tufts.map(footed),
		fit,
		share,
		reach,
		true,
		[{ mesh: dryTuft(true), error: TUFT_ERROR }],
		STRAW_GLOW,
	);
	const plainGrit = [{ mesh: gritPatch(true), error: GRIT_ERROR }];
	standFloor(field, gritPatch(), town.grit, fit, share, reach, false, plainGrit);
	standFloor(field, fieldStone(), town.stones.map(footed), fit, share, reach, true, [
		{ mesh: fieldStone(true), error: STONE_ERROR },
	]);
	for (const kind of CROP_KINDS)
		standFloor(
			field,
			crop(kind, 0),
			town.rows.filter((plant) => plant.crop === kind),
			fit,
			every,
			() => GARDEN_REACH,
			true,
			[
				{ mesh: crop(kind, 1), error: 0.012 },
				{ mesh: crop(kind, 2), error: 0.05 },
			],
		);
	/** A clump of flowers, or one part of it, with its plainer forms. */
	const standFlowers = (
		spots: readonly FloorSpot[],
		kind: FlowerKind,
		part?: FlowerPart,
		glow?: string,
		some: PerPreset = every,
	) => {
		const [near, ...plainer] = FLOWER_ERRORS.map((error, level) => ({
			mesh: flowerClump(kind, level, part),
			error,
		})) as [{ mesh: Build; error: number }, ...{ mesh: Build; error: number }[]];
		standFloor(field, near.mesh, spots.map(footed), fit, some, reach, false, plainer, glow);
	};
	standFlowers(town.flowers, 'dry', undefined, undefined, share);
	// The sun shines red through a poppy's petals and not through its stalk, so each has its own batch.
	for (const [kind, part, glow] of [
		['poppy', 'petals', POPPY_GLOW],
		['poppy', 'stalks'],
		['chamomile'],
		['mallow'],
	] as const)
		standFlowers(town.blooms[kind], kind, part, glow);
	standFloor(field, leafLitter(), town.leaves, fit, share, reach, false);
	const wrack = beachWrack();
	standFloor(field, driedWeed(), wrack.weed, fit, share, reach, false);
	standFloor(field, gritPatch(), wrack.shells, fit, share, reach, false, plainGrit);
	await pace();
	standTurf(field, sway, fit);
	// The banks' dry grass covers the whole town, so its far tufts thin out and those out of view cost
	// nothing.
	const straw = await createGrass(field, {
		height: (x, z) => held(x, z, drawnGround(x, z)),
		area: { x: TOWN.x, z: TOWN.z, size: (TOWN.radius + BANK_MARGIN) * 2 },
		count: BANK_TUFTS,
		seed: 57,
		blades: 16,
		segments: 2,
		shapes: 2,
		// Thin flat blades, since a wide folded one shows a dark half.
		blade: { widthAt: (t) => 0.0052 * (1 - t) ** 0.7, fold: 0 },
		where: town.grassy,
		drawDistance: BANK_REACH,
		maxSlope: 1.4,
		color: BANK_COLOR,
		wind: wind.field,
		camera,
	});
	for (const batch of straw.batches) unmirrored(batch);
	/**
	 * In the lowest quality tier no shadow falls on the trees. A crown's many small leaves cover each
	 * pixel several times, and a tablet with little memory spends as long on their shadow lookups as
	 * on the rest of the picture.
	 */
	const fitCrowns = () => {
		const { lowest } = ctx.quality.governor;
		for (const batch of crowns) batch.setReceiveShadows(!lowest);
	};
	fitCrowns();
	ctx.quality.onChange(() => {
		straw.fit(ctx.quality.preset);
		fitCrowns();
	});
	return {
		// The island's sound reads the same air, for the wind's and the leaves' levels.
		wind,
		failure,
		update() {
			fit.update();
			// The field's box follows the camera, and a gust fades, so it steps every frame. A page
			// that shares the field steps it for every reader.
			if (ownWind) wind.update();
			sway.update();
			straw.setWindLayer(wind.field);
		},
	};
}
