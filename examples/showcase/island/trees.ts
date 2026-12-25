// The island's trees: tall cypresses on the upper slopes and along the lanes, wide umbrella pines by
// the coast, low olives in groves and holm oaks in the forest, each where the town plan puts it, with
// oleanders along the lanes. The pines, olives, oaks, oleanders and cypresses are models built by
// script in Blender (`models.ts`): near copies draw as meshes whose levels thin with distance and
// sway in the wind, and far ones hand over to the engine's octahedral cards, baked from each plant
// by the island's build, so the whole forest fits one view. A page that draws the island before the
// cypress model arrives keeps its code-built spires in their place, and those spires return if the
// model cannot load.
import {
	type Camera,
	type InstanceBatch,
	type LoadGltfOptions,
	type PerspectiveCamera,
	type QualityPreset,
	quat,
	type SketchContext,
} from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import {
	createImpostors,
	handOverCards,
	handOverDistance,
	handOverMeshes,
	handOverSwitches,
	type ImpostorBatch,
} from '@null3d/impostors';
import { createWind, type Wind } from '@null3d/wind';
import { type Stand, type SwayLook, standPart, swayingPart } from '../../lib/blender-models';
import { markPlant } from '../../lib/layers';
import { Noise, random } from '../../lib/procedural';
import { createSway } from '../../lib/sway';
import { CROP_KINDS, crop } from './crops';
import { gardenPlants, inGardens } from './gardens';
import { footpath, inCore, underChurch } from './ground';
import { BAY, beachShare, golfShare, harbourShare, inland, TOWN, townShare } from './island';
import { type Build, build, type Color, cypress, finish, quad, shrub } from './kit';
import {
	loadPlants,
	loadShadeTree,
	type Plant,
	type PlantCard,
	type PlantKind,
	type Species,
} from './models';
import { placeShare } from './objects';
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
	type TreeSpot,
	treeSpots,
	UMBRELLA,
} from './plan';
import { gardenRows, type RowPlant } from './plots';
import {
	GARDEN_MARGIN,
	HOUSE_LOTS,
	onRetainingWall,
	parkLawns,
	squareFloor,
	squarePavingHeight,
	townGardens,
} from './town';
import { loadVines, standVines, vinePlaces } from './vines';
import {
	bankGrowth,
	dryFlower,
	dryTuft,
	type FloorSpot,
	fieldStone,
	gritPatch,
	insideHouses,
	pavingEdge,
	wallFoot,
} from './weeds';

/** The share of the plan's trees that each preset stands on the island. */
export const TREE_SHARE: Record<QualityPreset, number> = {
	low: 0.3,
	medium: 0.55,
	high: 0.8,
	ultra: 1,
};

/** The distance past which the fallback spires' far cypresses draw, as their plainest form, in meters. */
const FAR_SPIRES: Record<QualityPreset, number> = { low: 90, medium: 130, high: 130, ultra: 300 };

/** The wind field's box around the camera, in meters, and the cells across it. */
const WIND_BOX = 160;
const WIND_GRID = 64;

/** The tufts of grass on each park's lawn at High. */
const GRASS_TUFTS = 9000;
/** The blades' color: a summer lawn, drier than the turf of the golf course. */
const GRASS_COLOR = '#55752c';
/** The tufts of dry grass on the town's banks at High, and their color: straw with a little green. */
const BANK_TUFTS = 52000;
const BANK_COLOR = '#8d7a43';
/** How far a tuft draws, in meters. */
const GRASS_REACH = 170;

/** The layer that the sun sees and no camera does, for shadow casters that the views leave out. */
export const CASTER_LAYER = 1 << 2;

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
 * the card's flatness cannot show. Every plant follows it at every preset, so the swap happens at
 * one size whatever the screen, the render scale or the plant, and one baked card serves them all.
 */
const CARD_HAND_OVER_PIXELS = 40;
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

/** The tints of the floor's undergrowth: olive, lentisk and heath greens with dry straw among them. */
const FLOOR_TINTS = [
	[0.19, 0.28, 0.11],
	[0.24, 0.33, 0.14],
	[0.16, 0.24, 0.1],
	[0.3, 0.34, 0.17],
	[0.28, 0.29, 0.13],
] as const;
/** The tints of the fallen leaves: chestnut, oak and olive browns, and grey litter. */
const LITTER_TINTS = [
	[0.34, 0.24, 0.12],
	[0.3, 0.26, 0.14],
	[0.26, 0.24, 0.17],
	[0.38, 0.3, 0.17],
	[0.22, 0.2, 0.14],
] as const;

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

/** The height at which a tree stands so that no side of its root flare hangs over a slope. */
function rooted({ x, y, z, scale }: TreeSpot): number {
	const reach = FLARE * scale;
	const ground = groundHeight(x, z);
	const lowest = Math.min(
		groundHeight(x - reach, z),
		groundHeight(x + reach, z),
		groundHeight(x, z - reach),
		groundHeight(x, z + reach),
	);
	return y - Math.max(0, ground - lowest);
}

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
	const ground = { height: drawnGround, free };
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
	const inner = bankGrowth(close, { ...ground, lee }, footpath, CHURCH_BANK_STEP);
	const banks = {
		tufts: [...outer.tufts, ...inner.tufts],
		grit: [...outer.grit, ...inner.grit],
		stones: [...outer.stones, ...inner.stones],
		leaves: [...outer.leaves, ...inner.leaves],
		flowers: [...outer.flowers, ...inner.flowers],
		shrubs: [...outer.shrubs, ...inner.shrubs],
	};
	const foot = wallFoot(HOUSE_LOTS, drawnGround, offRoad);
	const edge = pavingEdge(paving, ground, squarePavingHeight);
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
				drawnGround,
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
					y: y - 0.01,
					z: pz,
					turn: tone * 6.3,
					scale: 0.45 + size * 0.5,
					tint: [0.2 + tone * 0.1, 0.15 + tone * 0.06, 0.08],
				});
			if (lies < 0.012 + 0.16 * near)
				shells.push({
					x: px,
					y,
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
	readonly undergrowth: readonly FloorSpot[];
	readonly litter: readonly FloorSpot[];
}
let floor: Floor | undefined;
const floorSpots = (): Floor => (floor ??= placeFloor());

/** Places the forest floor's plants. */
function placeFloor(): Floor {
	const next = random(4801);
	const held = onHouse();
	const undergrowth: FloorSpot[] = [];
	const litter: FloorSpot[] = [];
	const lawns = parkLawns();
	for (let x = -430; x <= 430; x += FLOOR_CELL)
		for (let z = -400; z <= 400; z += FLOOR_CELL) {
			const px = x + (next() - 0.5) * FLOOR_CELL * 0.8;
			const pz = z + (next() - 0.5) * FLOOR_CELL * 0.8;
			const [bush, leaf, size, turn] = [next(), next(), next(), next()];
			if (inland(px, pz) < 7 || beachShare(px, pz) > 0.12) continue;
			if (roadEdge(px, pz) < 1.6 || slopeAt(px, pz) > 1.6) continue;
			if (inCore(px, pz) || held(px, pz) || lawns.some((lawn) => lawn.where(px, pz))) continue;
			const shade = canopyAt(px, pz);
			// The golf course's mown turf keeps clear, and its rough and its woods take the floor.
			if (golfShare(px, pz) > 0.02 && shade < 0.25) continue;
			const y = groundHeight(px, pz);
			// Fallen leaves and twigs lie under every crown and across the open ground between them.
			if (leaf < 0.24 + 0.66 * shade)
				litter.push({
					x: px,
					y: y - 0.03,
					z: pz,
					turn: turn * 6.3,
					scale: 0.7 + size * 0.7,
					tint: LITTER_TINTS[Math.floor(turn * LITTER_TINTS.length)] as readonly [
						number,
						number,
						number,
					],
				});
			// Low scrub grows in the shade of a closed wood, and only a stray clump shows in the open.
			if (shade > FLOOR_SHADE && bush < 0.12 + 0.85 * Math.min(1, (shade - FLOOR_SHADE) / 0.5))
				undergrowth.push({
					x: px,
					y: y - 0.06,
					z: pz,
					turn: turn * 6.3,
					scale: 0.45 + size * 0.5,
					tint: FLOOR_TINTS[Math.floor(bush * FLOOR_TINTS.length)] as readonly [
						number,
						number,
						number,
					],
				});
		}
	return { undergrowth, litter };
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

/** Stands a batch of the floor's spots, at the preset's share and draw reach, with plainer levels. */
function standFloor(
	ctx: SketchContext,
	mesh: Build,
	spots: readonly FloorSpot[],
	share: number,
	reach: number,
	castShadows: boolean,
	levels: readonly { mesh: Build; error: number }[] = [],
): void {
	const kept = standing(spots, share);
	if (kept.length === 0) return;
	const near = ctx.geometry.fromArrays(finish(mesh));
	if (levels.length > 0)
		near.setLevels(
			levels.map(({ mesh, error }) => ({ mesh: ctx.geometry.fromArrays(finish(mesh)), error })),
		);
	const batch = ctx.scene.createInstances(near, kept.length, {
		material: ctx.materials.standard({ vertexColors: true, roughness: 1, doubleSided: true }),
		colors: true,
		castShadows,
		receiveShadows: true,
	});
	kept.forEach((spot, k) => {
		batch.positions.set([spot.x, spot.y, spot.z], k * 3);
		batch.rotations.set(quat.fromEuler(quat.create(), 0, spot.turn, 0), k * 4);
		// Scrub and litter spread wider than they rise, as low growth on a floor does.
		batch.scales.set([spot.scale * 1.15, spot.scale, spot.scale * 1.15], k * 3);
		batch.colors?.set([...spot.tint, 1], k * 4);
	});
	batch.markDirty();
	batch.setDrawRange(0, reach);
	markPlant(batch);
}

/**
 * How far each part's freest tips move in a wind of one meter a second, in meters, how stiff it is
 * near its root, and how far its leaves flutter. The wood and the leaves share the bend, so the
 * leaves stay on their twigs, and the leaves flutter on top.
 */
const SWAY: Record<PlantKind, SwayLook> = {
	cypress: { sway: 0.014, stiffness: 2, rustle: 0.018 },
	'stone-pine': { sway: 0.025, stiffness: 2, rustle: 0.03 },
	olive: { sway: 0.02, stiffness: 2, rustle: 0.03 },
	'holm-oak': { sway: 0.016, stiffness: 2, rustle: 0.02 },
	oleander: { sway: 0.015, stiffness: 1.5, rustle: 0.02 },
};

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
		translucency: { share: 0.22, color: [0.34, 0.42, 0.16] },
	},
} as const satisfies Record<string, SwayLook>;

/** Whether a tree stands in one of the square's beds, over the paving. */
const inBed = ({ x, z }: TreeSpot): boolean =>
	Math.abs(x - SQUARE.x) < SQUARE.hx && Math.abs(z - SQUARE.z) < SQUARE.hz;

/** Whether a tree of the plan stands in the square or beside it, where the old trees grow. */
const inSquare = ({ x, z }: TreeSpot): boolean =>
	Math.hypot(x - SQUARE.x, z - SQUARE.z) < OLD_TREE_REACH;

/** The trees that also grow as wild scrub, and which of the scrub's places each one takes. */
const SCRUB: readonly (readonly [Species, (share: number) => boolean])[] = [
	['holm-oak', (share) => share < SCRUB_OAK],
	['olive', (share) => share >= SCRUB_OAK],
];
/** The share of the scrub that is dark oak; the rest is gray wild olive. */
const SCRUB_OAK = 0.62;
/** A bush's size as its tree, for each unit of the plan's shrub scale. */
const SCRUB_SIZE = 0.21;
/** How deep a bush of its tree's full size would stand in the ground, in meters, to hide its trunk. */
const SCRUB_SUNK = 1.1;

/** A shrub of the plan as a stand. Its turn comes from its number, since the plan gives it none. */
const bushStand = (
	{ x, y, z, scale }: { x: number; y: number; z: number; scale: number },
	k: number,
): Stand => ({ x, y, z, yaw: Math.imul(k + 1, 2654435761) / 683565275, size: scale });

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
function typicalSize(stands: readonly Stand[]): number {
	const sizes = stands.map((stand) => stand.size).sort((a, b) => a - b);
	return sizes[sizes.length >> 1] as number;
}

/**
 * The distance at which a plant hands its meshes over to its card: where a copy of the plant's
 * typical size stands {@link CARD_HAND_OVER_PIXELS} pixels tall in the drawn view. The drawn view
 * is the canvas in device pixels at the render scale that draws it.
 */
function cardHandOver(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	card: PlantCard,
	stands: readonly Stand[],
	pixels: number,
): number {
	const viewport = ctx.engine.viewport;
	return handOverDistance({
		height: card.size[1] * typicalSize(stands),
		pixels,
		fov: camera.fov,
		renderHeight: viewport.height * viewport.pixelRatio * ctx.quality.renderScale,
	});
}

/** The trees that stand at a preset's share, and the far canopy, with the wall's share left out. */
interface TreeStands {
	readonly kept: readonly TreeSpot[];
	readonly fills: readonly TreeSpot[];
}

/**
 * Each preset's stands, worked out once: a page that places the code spires before its first frame
 * and grows the models after it reads the same stands twice.
 */
const standsByPreset = new Map<QualityPreset, TreeStands>();

/** The trees that stand at the preset's share, and the far canopy, with the wall's share left out. */
function treeStands(ctx: SketchContext): TreeStands {
	const preset = ctx.quality.preset;
	let stands = standsByPreset.get(preset);
	if (!stands) {
		const onWall = onRetainingWall();
		const kept = standing(treeSpots(), TREE_SHARE[preset]).filter(
			(spot) => !onWall(spot.x, spot.z),
		);
		stands = { kept, fills: standing(fillSpots(), TREE_SHARE[preset]) };
		standsByPreset.set(preset, stands);
	}
	return stands;
}

/** The code-built spires that stand in the cypress model's place until it loads, or when it cannot. */
let fallbackSpires: { destroy(): void } | undefined;

/** Removes the fallback spires, once the cypress model stands in their place. */
function clearFallbackSpires(): void {
	fallbackSpires?.destroy();
	fallbackSpires = undefined;
}

/**
 * Places the code-built cypresses, for a page that draws the island before the cypress model lands.
 * It has no assets to wait for, so it runs in the same turn as the sketch. A page that grows the
 * island first places them from `createTrees` instead, only when the model is missing.
 */
export function createCypressSpires(ctx: SketchContext): void {
	if (fallbackSpires) return;
	const { kept, fills } = treeStands(ctx);
	fallbackSpires = placeCypresses(ctx, kept, fills);
}

/** Places the code spires of a list of spots, and answers with the call that frees them. */
function placeCypresses(
	ctx: SketchContext,
	kept: readonly TreeSpot[],
	fills: readonly TreeSpot[],
): { destroy(): void } {
	const preset = ctx.quality.preset;
	const spires = kept.filter((spot) => spot.kind === CYPRESS);
	// The far canopy's cypresses stand only as the plainest spires, past the near trees.
	const farSpires = fills.filter((spot) => spot.kind === CYPRESS);
	if (spires.length === 0 && farSpires.length === 0) return { destroy() {} };
	const mesh = ctx.geometry.fromArrays(finish(cypress(14, 18)));
	mesh.setLevels([
		{ mesh: ctx.geometry.fromArrays(finish(cypress(8, 8))), error: 0.03 },
		{ mesh: ctx.geometry.fromArrays(finish(cypress(5, 4))), error: 0.14 },
	]);
	const foliage = spireMap(ctx);
	const material = ctx.materials.standard({ map: foliage, vertexColors: true, roughness: 0.95 });
	const meshes = [mesh];
	const batches: InstanceBatch[] = [];
	if (spires.length > 0) {
		const batch = ctx.scene.createInstances(mesh, spires.length, {
			material,
			castShadows: true,
			receiveShadows: true,
		});
		fill(batch, spires);
		batches.push(markPlant(batch));
	}
	if (farSpires.length > 0) {
		const plain = ctx.geometry.fromArrays(finish(cypress(5, 4)));
		meshes.push(plain);
		const far = ctx.scene.createInstances(plain, farSpires.length, {
			material,
			castShadows: false,
			receiveShadows: true,
		});
		fill(far, farSpires);
		far.setDrawRange(FAR_SPIRES[preset], FILL_REACH);
		batches.push(markPlant(far));
	}
	return {
		destroy() {
			for (const batch of batches) batch.destroy();
			for (const part of meshes) part.destroy();
			material.destroy();
			foliage.destroy();
		},
	};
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
function standCards(ctx: SketchContext, card: PlantCard, stands: readonly Stand[]): ImpostorBatch {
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
		roughness: card.roughness,
		castShadows: true,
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
 * scene that placed the code spires before its first frame passes `spires: false`, so they are not
 * placed twice; the cypress model replaces them as soon as it loads. A page that passes its own
 * wind field steps it itself, once for every reader.
 */
export async function createTrees(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	{
		spires = true,
		wind: shared,
		load,
	}: { spires?: boolean; wind?: Wind; load?: LoadGltfOptions } = {},
): Promise<GrownTrees> {
	const preset = ctx.quality.preset;
	const { kept, fills } = treeStands(ctx);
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
	/** Says which plants stand plainer, and keeps the first error for the caller. */
	const missed = (what: string, error: unknown): undefined => {
		console.error(`island: ${what}`, error);
		failure ??= error;
	};
	const [{ species, cypress: cypressModel }, shadeTree, vines] = await Promise.all([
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
	const plant = (kind: PlantKind, model: Plant, stands: readonly Stand[]) => {
		if (stands.length === 0) return;
		const { wood, leaves, card } = model;
		// The plants' file carries the wood's errors written by hand, so each of its levels would
		// hand over through a dithered band, which shows on a trunk as a stipple. The levels differ
		// by less than a pixel where they switch, so the wood cuts between them at once.
		const woodDrawn = wood.mesh.levels.slice(0, LEVELS_DRAWN[ctx.quality.preset]);
		if (woodDrawn.length > 0)
			wood.mesh.setLevels(
				woodDrawn.map((level) => ({ ...level, fade: false })),
				{ fade: false },
			);
		// The wood bends with its leaves but has none to flutter, and its bark's own map gives its
		// roughness.
		const bark = { ...SWAY[kind], rustle: 0, roughness: 1 };
		const woodMaterial = swayingPart(sway, wood, bark, false);
		const leavesMaterial = swayingPart(sway, leaves, SWAY[kind], true);
		// The cards stand behind every group, at full coverage before the earliest switch. Each
		// group's own wood and leaves draw only to its own switch, so a frame takes one group's
		// cards rather than every tree of the species at once.
		const cards = standCards(ctx, card, stands);
		const pixels = kind === 'cypress' ? SPIRE_HAND_OVER_PIXELS : CARD_HAND_OVER_PIXELS;
		const groups = handOverGroups(stands, cardHandOver(ctx, camera, card, stands, pixels));
		for (const { stands: own, switchDistance } of groups) {
			handOverMeshes(
				markPlant(standPart(ctx, wood, own, woodMaterial, true, true)),
				switchDistance,
			);
			handOverMeshes(
				markPlant(standPart(ctx, leaves, own, leavesMaterial, true, true)),
				switchDistance,
			);
		}
		const earliest = groups[0]?.switchDistance;
		if (earliest !== undefined) handOverCards(cards.batch, earliest);
	};
	/** The plan's spots of one kind, as the stands of one model. */
	const standsOf = (kind: number): Stand[] =>
		[...kept, ...fills]
			.filter((spot) => spot.kind === kind && !(shadeTree && inSquare(spot)))
			.map((spot) => ({ ...spot, y: rooted(spot), yaw: spot.turn, size: spot.scale }));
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
			markPlant(standPart(ctx, part, stands, swayingPart(sway, part, look, cutout), true, true));
	}
	// Each kind's kept trees and its far canopy are copies of one model, which hands every copy over
	// to its card with distance.
	for (const { kind, species: name } of KINDS) plant(name, species[name], standsOf(kind));
	// The cypresses stand as their model at every distance, and as the code spires only while that
	// model is missing.
	if (cypressModel) {
		clearFallbackSpires();
		plant(
			'cypress',
			cypressModel,
			// Some spires grow slimmer than others.
			standsOf(CYPRESS).map((stand) => ({
				...stand,
				width: 1 - SPIRE_SLIMMER * placeShare(stand.x, stand.z, 31),
			})),
		);
	} else if (spires) {
		fallbackSpires = placeCypresses(ctx, kept, fills);
	}
	const shrubs = standing(shrubSpots(), TREE_SHARE[preset]);
	// The wild scrub is what the same trees grow to on poor ground that goats graze: low cushions of
	// dark oak, and gray wild olive among them. It also breaks the edges of the bare strips.
	const scrub = [
		...shrubs.filter((spot) => spot.wild),
		...standing(edgeScrub(), TREE_SHARE[preset]),
	].map(bushStand);
	for (const [name, grows] of SCRUB)
		plant(
			name,
			species[name],
			scrub
				.filter((spot) => grows(placeShare(spot.x, spot.z)))
				.map((spot) => {
					const size = SCRUB_SIZE * spot.size;
					return { ...spot, y: spot.y - SCRUB_SUNK * size, size };
				}),
		);
	const town = townGrowth();
	if (vines) {
		const yards = [...shrubs.filter(inTown), ...standing(town.shrubs, TREE_SHARE[preset])];
		standVines(ctx, sway, vines, vinePlaces(HOUSE_LOTS, yards, drawnGround));
	}
	// The bushes in flower stand where people planted them, by the houses and along the roads.
	const planted = shrubs.filter((spot) => !spot.wild);
	plant(
		'oleander',
		species.oleander,
		planted.filter((spot) => !(vines && inTown(spot))).map(bushStand),
	);
	// The floor under the near woods: low scrub that holds the shade, and fallen litter beneath it.
	standFloor(
		ctx,
		shrub(180),
		floorSpots().undergrowth,
		FLOOR_SHARE[preset],
		FLOOR_REACH[preset],
		false,
	);
	standFloor(
		ctx,
		leafLitter(),
		floorSpots().litter,
		FLOOR_SHARE[preset],
		FLOOR_REACH[preset],
		false,
	);
	const [share, reach] = [FLOOR_SHARE[preset], FLOOR_REACH[preset]];
	standFloor(ctx, dryTuft(), town.tufts, share, reach, true);
	standFloor(ctx, gritPatch(), town.grit, share, reach, false);
	standFloor(ctx, fieldStone(), town.stones, share, reach, true);
	for (const kind of CROP_KINDS)
		standFloor(
			ctx,
			crop(kind, 0),
			town.rows.filter((plant) => plant.crop === kind),
			1,
			GARDEN_REACH,
			true,
			[
				{ mesh: crop(kind, 1), error: 0.012 },
				{ mesh: crop(kind, 2), error: 0.05 },
			],
		);
	standFloor(ctx, dryFlower(), town.flowers, share, reach, false);
	standFloor(ctx, leafLitter(), town.leaves, share, reach, false);
	const wrack = beachWrack();
	standFloor(ctx, leafLitter(), wrack.weed, share, reach, false);
	standFloor(ctx, gritPatch(), wrack.shells, share, reach, false);
	const lawns = await Promise.all(
		parkLawns().map((lawn, k) =>
			createGrass(ctx, {
				height: lawn.height,
				area: { x: lawn.x, z: lawn.z, size: lawn.size },
				count: GRASS_TUFTS,
				seed: 41 + k,
				clump: 0,
				blades: 9,
				segments: 2,
				shapes: 2,
				where: lawn.where,
				color: GRASS_COLOR,
				wind: wind.field,
				// The lawns set their own draw range, so their rows stay a batch on both paths.
				compute: false,
			}),
		),
	);
	for (const lawn of lawns) {
		for (const batch of lawn.batches) markPlant(batch).setDrawRange(0, GRASS_REACH);
	}
	// The banks' dry grass covers the whole town, so its far tufts thin out and those out of view cost
	// nothing.
	const straw = await createGrass(ctx, {
		height: drawnGround,
		area: { x: TOWN.x, z: TOWN.z, size: (TOWN.radius + BANK_MARGIN) * 2 },
		count: BANK_TUFTS,
		seed: 57,
		blades: 11,
		segments: 2,
		shapes: 2,
		where: town.grassy,
		maxSlope: 1.4,
		color: BANK_COLOR,
		wind: wind.field,
		camera,
	});
	for (const batch of straw.batches) markPlant(batch);
	lawns.push(straw);
	ctx.quality.onChange(() => {
		for (const lawn of lawns) lawn.fit(ctx.quality.preset);
	});
	return {
		// The island's sound reads the same air, for the wind's and the leaves' levels.
		wind,
		failure,
		update() {
			// The field's box follows the camera, and a gust fades, so it steps every frame. A page
			// that shares the field steps it for every reader.
			if (ownWind) wind.update();
			sway.update();
			for (const lawn of lawns) lawn.setWindLayer(wind.field);
		},
	};
}
