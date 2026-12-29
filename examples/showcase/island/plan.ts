// The island's stored plan: the roads and house plots that write-layout.ts laid out, which every
// device loads the same. Around them this module bakes the final ground and places the worked terraces
// with their olives, the strands of cypress, the umbrella pines by the coast and the closed forest over
// the rest. Nothing stands on a road, in a plot or too close to its own kind. The plan decodes as the
// module loads; the ground bakes, and the terraces, trees and shrubs are placed, at their first read,
// so a scene's code loads before that work runs.
import { hash01 } from '../../lib/compare-scene';
import { random } from '../../lib/procedural';
import {
	bake,
	groundHeight as bakedHeight,
	roadEdge as bakedRoadEdge,
	slopeAt as bakedSlope,
	CELL,
	CHURCH_AT,
	COURT_DOOR,
	COURT_OPEN,
	COURT_WALLS,
	cellAt,
	clumps,
	edgeGrid,
	FOUNTAIN_WATER,
	fromCell,
	inCore,
	inWorld,
	KEEPS,
	LOOKUP,
	type Lot,
	lookupKey,
	naturalGrid,
	onHilltop,
	rasterAll,
	read,
	SIDE,
	SQUARE,
	STAIR_HALF,
	TERRACE_RISE,
	type Tread,
	toCell,
	workedAt,
} from './ground';
import {
	BAY,
	beachShare,
	GOLF,
	GROUND,
	golfShare,
	harbourShare,
	hypot,
	inland,
	naturalHeight,
	northOfRidge,
	onOutcrop,
	SEA_LEVEL,
	sandAt,
	townShare,
	VILLAGES,
	WET_SAND,
} from './island';
import { GARDEN_POOLS, HOUSE_KINDS, POOL_PAVING, type PoolWater } from './kit';
import LAYOUT from './layout.json';
import { PARKS, type Road, type RoadPoint } from './routes';

export {
	CHURCH_AT,
	circleRadius,
	FEWEST_ON_LANE,
	FOUNTAIN_WATER,
	KEEPS,
	type Lot,
	MOST_OFF_FORM,
	MOST_OFF_GROUND,
	NEIGHBOUR,
	SQUARE,
	STEEPEST_DRIVE,
	stairTreads,
	WALL_EDGE,
} from './ground';

/** The tree kinds, as the scene's plant records number them. */
export const CYPRESS = 0;
export const UMBRELLA = 1;
export const OLIVE = 2;
export const OAK = 3;

/** One tree: its kind, its place, its turn and its size. */
export interface TreeSpot {
	kind: number;
	x: number;
	y: number;
	z: number;
	turn: number;
	scale: number;
}

/** One stretch of a terrace's dry stone wall, along the contour. */
export interface TerraceWall {
	ax: number;
	ay: number;
	az: number;
	bx: number;
	by: number;
	bz: number;
}

/** A shrub: its place and size, and whether it is wild scrub, away from the gardens and the roads. */
export interface ShrubSpot {
	x: number;
	y: number;
	z: number;
	scale: number;
	wild: boolean;
}

/**
 * Each golf hole: its stations in the course's own meters, each with its half width. The fairways wind
 * between belts of trees.
 */
export const HOLES: readonly (readonly (readonly [number, number, number])[])[] = [
	[
		[-125, 52, 9],
		[-85, 44, 14],
		[-40, 62, 17],
		[10, 56, 16],
		[52, 34, 11],
	],
	[
		[-128, -8, 9],
		[-90, -20, 13],
		[-48, -6, 15],
		[-12, 8, 13],
	],
	[
		[-92, -62, 9],
		[-48, -74, 13],
		[6, -66, 15],
		[50, -50, 12],
	],
	[
		[46, -6, 9],
		[84, -22, 13],
		[118, -14, 12],
		[136, 18, 9],
	],
];

/** The distance from a point to a chain of stations' edge, in meters, below 0 on it. */
export function holeEdge(x: number, z: number): number {
	const [u, v] = [x - GOLF.x, z - GOLF.z];
	let best = Number.POSITIVE_INFINITY;
	for (const stations of HOLES)
		for (let k = 0; k + 1 < stations.length; k++) {
			const [ax, az, aw] = stations[k] as readonly [number, number, number];
			const [bx, bz, bw] = stations[k + 1] as readonly [number, number, number];
			const [dx, dz] = [bx - ax, bz - az];
			const t = Math.min(1, Math.max(0, ((u - ax) * dx + (v - az) * dz) / (dx * dx + dz * dz)));
			best = Math.min(best, hypot(u - (ax + dx * t), v - (az + dz * t)) - (aw + (bw - aw) * t));
		}
	return best;
}

/** Decodes the stored plan. */
function decodeLayout(): {
	roads: Road[];
	lots: Lot[];
	stairs: Tread[][];
	walks: Tread[][];
	aprons: Tread[][];
} {
	const toPoints = (flat: readonly number[]): RoadPoint[] => {
		const points: RoadPoint[] = [];
		for (let k = 0; k + 2 < flat.length; k += 3)
			points.push({
				x: (flat[k] as number) / 100,
				y: (flat[k + 1] as number) / 1000,
				z: (flat[k + 2] as number) / 100,
			});
		return points;
	};
	const roads = LAYOUT.roads.map(
		({ half, end, radius, points }): Road => ({
			half,
			end: end as Road['end'],
			radius,
			points: toPoints(points),
		}),
	);
	const stairs = LAYOUT.stairs.map(toPoints);
	// A house on a village's crown opens on its stair, which stands in for a road.
	const every = [
		...roads,
		...stairs.map((points): Road => ({ points, half: 0.8, end: 'path', radius: 0 })),
	];
	const lots = LAYOUT.lots.map((f): Lot => {
		const road = every[f[6] as number] as Road;
		return {
			x: (f[0] as number) / 100,
			y: (f[1] as number) / 100,
			z: (f[2] as number) / 100,
			yaw: (f[3] as number) / 10000,
			kind: f[4] as number,
			garden: f[5] as number,
			road,
			gate: road.points[f[7] as number] as RoadPoint,
			plot: [(f[8] as number) / 100, (f[9] as number) / 100, (f[10] as number) / 100],
			reach: (f[11] as number) / 100,
			tone: (f[12] as number) / 1000,
		};
	});
	// The foot of every flight gains an apron to its street, and its top gives way to a level court
	// walk, which rounds the court's closed walls and enters at its open front, so every stair reaches
	// the door.
	const flights: Tread[][] = [];
	const walks: Tread[][] = [];
	const aprons: Tread[][] = [];
	stairs.forEach((points, k) => {
		aprons.push(footApron(points, roads));
		const [, , ky] = KEEPS[k] as readonly [number, number, number];
		const [kx, kz] = KEEPS[k] as readonly [number, number, number];
		const flight = points.map((p) => ({ ...p }));
		while (flight.length > 1 && nearCourtWall(flight[flight.length - 1] as Tread, kx, kz))
			flight.pop();
		flights.push(flight);
		walks.push(courtWalk(flight[flight.length - 1] as Tread, kx, kz, ky));
	});
	return { roads, lots, stairs: flights, walks, aprons };
}

/** How near a court wall a tread's edge may stand, in meters. */
const COURT_CLEAR = STAIR_HALF + 0.15;
/** How far from a court's middle its walk runs, past the walls and the tread's width, in meters. */
const COURT_LANE = COURT_OPEN + STAIR_HALF + 0.5;

/** Whether a tread at a place would stand in, or against, one of a court's closed walls. */
function nearCourtWall(point: { x: number; z: number }, kx: number, kz: number): boolean {
	const [u, v] = [point.x - kx, point.z - kz];
	return COURT_WALLS.some(
		([x0, z0, x1, z1]) =>
			u > x0 - COURT_CLEAR && u < x1 + COURT_CLEAR && v > z0 - COURT_CLEAR && v < z1 + COURT_CLEAR,
	);
}

/** A place on the lane that runs round a court, at a distance along it from the court's open front. */
function lanePlace(along: number): { x: number; z: number } {
	const lane = COURT_LANE;
	const side = 2 * lane;
	let a = ((along % (4 * side)) + 4 * side) % (4 * side);
	if (a <= lane) return { x: a, z: lane };
	a -= lane;
	if (a <= side) return { x: lane, z: lane - a };
	a -= side;
	if (a <= side) return { x: lane - a, z: -lane };
	a -= side;
	if (a <= side) return { x: -lane, z: -lane + a };
	a -= side;
	return { x: -lane + a, z: lane };
}

/** The walk from a flight's clear end, round the court's outside, in at its open front, to the door. */
function courtWalk(end: Tread, kx: number, kz: number, y: number): Tread[] {
	const lane = COURT_LANE;
	let [u, v] = [end.x - kx, end.z - kz];
	// Out to the lane that runs round the court, past the walls.
	if (Math.abs(u) >= Math.abs(v)) u = Math.sign(u || 1) * lane;
	else v = Math.sign(v || 1) * lane;
	const start = { x: kx + u, z: kz + v };
	// The walk's start on the lane, as a distance round from the court's open front.
	const along =
		Math.abs(u) >= Math.abs(v)
			? u > 0
				? lane + (lane - v)
				: 5 * lane + (v + lane)
			: v > 0
				? u >= 0
					? u
					: 8 * lane + u
				: 3 * lane + (lane - u);
	const points: Tread[] = [
		{ x: end.x, y, z: end.z },
		{ x: start.x, y, z: start.z },
	];
	// The shorter way round the lane to the open front, then straight in to the door.
	const way = along <= 4 * lane ? -1 : 1;
	const span = way < 0 ? along : 8 * lane - along;
	const steps = Math.max(1, Math.ceil(span / 2));
	for (let n = 1; n <= steps; n++) {
		const a = along + way * span * (n / steps);
		const p = lanePlace(a);
		points.push({ x: kx + p.x, y, z: kz + p.z });
	}
	const inner = Math.max(1, Math.ceil((lane - COURT_DOOR.z) / 2));
	for (let n = 1; n <= inner; n++) {
		const z = lane + (COURT_DOOR.z - lane) * (n / inner);
		points.push({ x: kx + COURT_DOOR.x, y, z: kz + z });
	}
	// Where the flight's top stands below the court, the walk rises to the court over its first stretch.
	const rise = y - (end.y as number);
	if (rise > 0.05) {
		let along = 0;
		for (let n = 0; n < points.length; n++) {
			const p = points[n] as Tread;
			if (n > 0) {
				const q = points[n - 1] as Tread;
				along += hypot(p.x - q.x, p.z - q.z);
			}
			p.y = (end.y as number) + rise * Math.min(1, along / 4);
		}
	}
	return points;
}

/** Lengthens a stair at its foot, in level steps of about this many meters, until it stands on its road. */
const STAIR_FOOT_STEP = 1.5;

/** How far a place lies outside the nearest road's edge, in meters; negative on the road. */
function roadGap(x: number, z: number, roads: readonly Road[]): number {
	let least = Number.POSITIVE_INFINITY;
	for (const road of roads)
		for (const p of road.points) least = Math.min(least, hypot(p.x - x, p.z - z) - road.half);
	return least;
}

/**
 * The apron that runs a stair's foot on to its road, along the line of the stair's first step, so the
 * foot meets the road without a turn. Where that line misses the road, it runs to the nearest edge.
 */
function footApron(
	points: readonly { x: number; y: number; z: number }[],
	roads: readonly Road[],
): Tread[] {
	const foot = points[0] as { x: number; y: number; z: number };
	const next = points[1] as { x: number; y: number; z: number } | undefined;
	if (roadGap(foot.x, foot.z, roads) <= 0.3) return [];
	if (next) {
		const length = hypot(foot.x - next.x, foot.z - next.z) || 1;
		const [ux, uz] = [(foot.x - next.x) / length, (foot.z - next.z) / length];
		for (let reach = STAIR_FOOT_STEP; reach <= 20; reach += STAIR_FOOT_STEP) {
			const x = foot.x + ux * reach;
			const z = foot.z + uz * reach;
			if (roadGap(x, z, roads) > 0.3) continue;
			let y = foot.y;
			let least = Number.POSITIVE_INFINITY;
			for (const road of roads)
				for (const p of road.points) {
					const d = hypot(p.x - x, p.z - z) - road.half;
					if (d < least) [least, y] = [d, p.y];
				}
			const apron: Tread[] = [];
			const steps = Math.max(1, Math.ceil(reach / STAIR_FOOT_STEP));
			for (let k = steps; k >= 1; k--) {
				const t = k / steps;
				apron.unshift({
					x: foot.x + ux * reach * t,
					y: foot.y + (y - foot.y) * t,
					z: foot.z + uz * reach * t,
				});
			}
			apron.push(foot);
			return apron;
		}
	}
	let [nearest, reach, half] = [foot, Number.POSITIVE_INFINITY, 0];
	for (const road of roads)
		for (const p of road.points) {
			const d = hypot(p.x - foot.x, p.z - foot.z) - road.half;
			if (d < reach) [nearest, reach, half] = [p, d, road.half];
		}
	if (reach <= 0) return [];
	const whole = reach + half;
	const apron: Tread[] = [];
	const steps = Math.ceil((reach + 0.3) / STAIR_FOOT_STEP);
	for (let k = 1; k <= steps; k++) {
		const t = (k / steps) * ((reach + 0.3) / whole);
		apron.unshift({
			x: foot.x + (nearest.x - foot.x) * t,
			y: foot.y + (nearest.y - foot.y) * t,
			z: foot.z + (nearest.z - foot.z) * t,
		});
	}
	// Its last stretch runs along the stair's first step, so the foot meets the tread without a turn.
	// A stair of one point has no first step, so its stretch runs to the road point instead.
	const ahead = next ?? nearest;
	const sl = hypot(ahead.x - foot.x, ahead.z - foot.z) || 1;
	const lead = Math.min(1.5, reach / 2) / sl;
	apron.push({
		x: foot.x - (ahead.x - foot.x) * lead,
		y: foot.y,
		z: foot.z - (ahead.z - foot.z) * lead,
	});
	apron.push(foot);
	return apron;
}

/** The stored plan, decoded: a house names its road and gate. */
const decoded = decodeLayout();
/** The finished road network. */
export const ROADS: readonly Road[] = decoded.roads;
/** The house plots, in the order the roads reach them. */
export const LOTS: readonly Lot[] = decoded.lots;
/** The stone stair from each village up to its hill's tower's door: its points, with their heights. */
export const STAIRS: readonly (readonly Tread[])[] = decoded.stairs;
/** The level court walk from each flight's top, round the court's outside, to its door. */
export const STAIR_WALKS: readonly (readonly Tread[])[] = decoded.walks;
/** The apron from each flight's foot to the street below it. */
export const STAIR_APRONS: readonly (readonly Tread[])[] = decoded.aprons;

/** Whether the stored plan's ground has been baked. */
let baked = false;

/** Bakes the stored plan's roads, plots and stairs into the ground, the first time a reader asks. */
function bakeStored(): void {
	if (baked) return;
	baked = true;
	rasterAll(ROADS);
	bake(LOTS, [...STAIRS, ...STAIR_APRONS]);
}

/** The height of the ground at a point, in meters, with its roads and house plots cut in. */
export function groundHeight(x: number, z: number): number {
	bakeStored();
	return bakedHeight(x, z);
}

/** The squares along each side of the grid that the ground is drawn on near the camera. */
export const NEAR_GRID = 1024;
/** The same count on that grid and on the grids that the ground is drawn on a little way off. */
export const DRAWN_GRIDS = [NEAR_GRID, 768, 512, 384] as const;
/** How far over the ground a thin sheet may lie to clear the ground's faces, in meters. */
const MOST_LIFT = 0.28;

/**
 * The least and most height at a point of the straight faces that span a ground's heights, on a grid of
 * so many squares a side. A square may be split along either diagonal, and each gives one of the two.
 */
export function faceSpan(
	x: number,
	z: number,
	cells: number,
	height: (x: number, z: number) => number,
): readonly [low: number, high: number] {
	const side = GROUND / cells;
	const [u, v] = [(x + GROUND / 2) / side, (z + GROUND / 2) / side];
	const [i, k] = [Math.floor(u), Math.floor(v)];
	const [s, t] = [u - i, v - k];
	const corner = (a: number, c: number) =>
		height((i + a) * side - GROUND / 2, (k + c) * side - GROUND / 2);
	const [h00, h10, h01, h11] = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)];
	const one =
		s > t ? h00 + s * (h10 - h00) + t * (h11 - h10) : h00 + t * (h01 - h00) + s * (h11 - h01);
	const other =
		s + t < 1
			? h00 + s * (h10 - h00) + t * (h01 - h00)
			: h11 + (1 - s) * (h01 - h11) + (1 - t) * (h10 - h11);
	return [Math.min(one, other), Math.max(one, other)];
}

/** The higher of the two heights that `faceSpan` gives. */
export const faceHeight = (...at: Parameters<typeof faceSpan>): number => faceSpan(...at)[1];

/**
 * The height of the ground's drawn faces at a point, or of the ground itself where that is higher. A
 * thin sheet that lies on this shows, where one on the ground's own height would sink into the
 * straight faces that span each of the ground's hollows.
 */
export function facedGround(x: number, z: number): number {
	const ground = groundHeight(x, z);
	let high = ground;
	for (const cells of DRAWN_GRIDS) high = Math.max(high, faceHeight(x, z, cells, groundHeight));
	return Math.min(high, ground + MOST_LIFT);
}

/** The ground's steepness at a point, as the rise over the run. */
export function slopeAt(x: number, z: number): number {
	bakeStored();
	return bakedSlope(x, z);
}

/** How far a point lies from the nearest road's edge, in meters, past the lookup's reach if far. */
export function roadEdge(x: number, z: number): number {
	bakeStored();
	return bakedRoadEdge(x, z);
}

/** How high a road's edge lies over the road's own line, and how far its middle stands over that. */
export const ROAD_LIFT = 0.3;
export const ROAD_CROWN = 0.06;
/**
 * How far a road's flat shoulder reaches past its asphalt, in meters, and how far under the asphalt
 * it lies. The shoulder holds a car parked at the kerb, whose wheels sit inside the body's edge,
 * rather than leaving them over the falling skirt.
 */
export const ROAD_VERGE = 1.35;
export const VERGE_DROP = 0.03;
/** How far a shoulder's skirt runs, in meters, and where it ends against the road's own line. */
export const ROAD_SKIRT = 0.9;
export const SKIRT_END = -0.15;

/** One straight piece of a road's line, with the road's half width. */
interface RoadPiece {
	readonly a: RoadPoint;
	readonly b: RoadPoint;
	readonly half: number;
}
/** The side of a cell that lists road pieces, and how far from a piece a cell still lists it, in meters. */
const PIECE_CELL = 16;
const PIECE_REACH = 14;
let roadPieces: Map<number, RoadPiece[]> | undefined;
const pieceKey = (i: number, j: number) => i * 4096 + j;
const pieceCell = (value: number) => Math.floor(value / PIECE_CELL) + 2048;

/** The road pieces that pass near a point, or nothing far from every road. */
function piecesNear(x: number, z: number): readonly RoadPiece[] {
	if (!roadPieces) {
		roadPieces = new Map();
		for (const { points, half } of ROADS)
			for (let k = 0; k + 1 < points.length; k++) {
				const [a, b] = [points[k] as RoadPoint, points[k + 1] as RoadPoint];
				const [i0, i1] = [Math.min(a.x, b.x) - PIECE_REACH, Math.max(a.x, b.x) + PIECE_REACH];
				const [j0, j1] = [Math.min(a.z, b.z) - PIECE_REACH, Math.max(a.z, b.z) + PIECE_REACH];
				for (let i = pieceCell(i0); i <= pieceCell(i1); i++)
					for (let j = pieceCell(j0); j <= pieceCell(j1); j++) {
						const list = roadPieces.get(pieceKey(i, j));
						if (list) list.push({ a, b, half });
						else roadPieces.set(pieceKey(i, j), [{ a, b, half }]);
					}
			}
	}
	return roadPieces.get(pieceKey(pieceCell(x), pieceCell(z))) ?? [];
}

/**
 * The height of the drawn surface at a point, in meters: a road's crowned asphalt, its flat shoulder
 * or its falling skirt, or the bare ground. An object by a road stands on it.
 */
export function drawnGround(x: number, z: number): number {
	const ground = groundHeight(x, z);
	if (roadEdge(x, z) > ROAD_VERGE + ROAD_SKIRT + 0.5) return ground;
	let [near, wide, line] = [Infinity, 0, 0];
	for (const { a, b, half } of piecesNear(x, z)) {
		const [dx, dz] = [b.x - a.x, b.z - a.z];
		const t = Math.max(
			0,
			Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)),
		);
		const d = hypot(x - (a.x + dx * t), z - (a.z + dz * t));
		if (d < near) [near, wide, line] = [d, half, a.y + (b.y - a.y) * t];
	}
	if (near <= wide) return line + ROAD_LIFT + ROAD_CROWN * (1 - (near / wide) ** 2);
	const shoulder = line + ROAD_LIFT - VERGE_DROP;
	const past = near - wide - ROAD_VERGE;
	if (past <= 0) return shoulder;
	if (past >= ROAD_SKIRT) return ground;
	return Math.max(ground, shoulder + ((line + SKIRT_END - shoulder) * past) / ROAD_SKIRT);
}

/**
 * The grids that the placement of the terraces, the trees and the shrubs reads, made when the plan
 * is first grown: the plots and drives, the cells near a terrace wall, and the cells below a
 * hillside house.
 */
let taken: Uint8Array = new Uint8Array(0);
let terraced: Uint8Array = new Uint8Array(0);
let viewed: Uint8Array = new Uint8Array(0);

/** Marks the plots near each cell of the lookup, which the trees read. */
function markPlots(): Uint8Array {
	const taken = new Uint8Array(SIDE * SIDE);
	for (const lot of LOTS) {
		const [w, back, front] = lot.plot;
		const reach = hypot(w, Math.max(back, front)) + 3;
		const span = Math.ceil(reach / CELL);
		const [ci, cj] = [toCell(lot.x), toCell(lot.z)];
		const [c, s] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		for (let j = Math.max(0, cj - span); j <= Math.min(SIDE - 1, cj + span); j++)
			for (let i = Math.max(0, ci - span); i <= Math.min(SIDE - 1, ci + span); i++) {
				const [dx, dz] = [fromCell(i) - lot.x, fromCell(j) - lot.z];
				const u = Math.abs(dx * c - dz * s);
				const v = dx * s + dz * c;
				if (u < w + 1.5 && v < front + 1.5 && v > -back - 1.5) taken[cellAt(i, j)] = 1;
			}
		// The drive stays clear of trees too.
		for (let t = 0; t <= 1; t += 0.1) {
			const [x, z] = [lot.gate.x + (lot.x - lot.gate.x) * t, lot.gate.z + (lot.z - lot.gate.z) * t];
			for (const [ox, oz] of [
				[0, 0],
				[2, 0],
				[-2, 0],
				[0, 2],
				[0, -2],
			] as const) {
				const [i, j] = [toCell(x + ox), toCell(z + oz)];
				if (i >= 0 && j >= 0 && i < SIDE && j < SIDE) taken[cellAt(i, j)] = 1;
			}
		}
	}
	return taken;
}

/** Whether a place's ground is taken by a plot or a drive. */
export function inPlot(x: number, z: number): boolean {
	const [i, j] = [toCell(x), toCell(z)];
	return i >= 0 && j >= 0 && i < SIDE && j < SIDE && taken[cellAt(i, j)] === 1;
}

/** True where the ground keeps clear of every tree: water, fairways, the beach, the square and lawns. */
/** Whether a point lies on or beside a village's stone stair. */
function onStair(x: number, z: number): boolean {
	return STAIRS.some((stair) => stair.some((p) => Math.abs(p.x - x) + Math.abs(p.z - z) < 3));
}

/** Whether a point lies in the opening toward the bay that only the first park's low trees stand in. */
function inParkView(x: number, z: number): boolean {
	const [px, pz] = PARKS[0] as readonly [number, number, number];
	const [dx, dz] = [x - px, z - pz];
	const d = hypot(dx, dz);
	if (d > 170) return false;
	const toBay = Math.atan2(BAY.z - pz, BAY.x - px);
	const off = Math.atan2(dz, dx) - toBay;
	return Math.cos(off) > 0.8;
}

function open(x: number, z: number): boolean {
	const d = inland(x, z);
	return (
		d < 5 ||
		(harbourShare(x, z) > 0.6 && d < 26) ||
		(golfShare(x, z) > 0.02 && holeEdge(x, z) < 5) ||
		inCore(x, z) ||
		(beachShare(x, z) > 0.2 && d < 58) ||
		PARKS.some(([px, pz, r]) => hypot(x - px, z - pz) < r * 0.62) ||
		onStair(x, z)
	);
}

/** A pool of the stored plan's gardens, in the world. */
export interface PoolFoot {
	readonly lot: Lot;
	/** The water's rectangle in the garden's own frame. */
	readonly water: PoolWater;
	/** The height of the water's surface in the world, in meters. */
	readonly level: number;
}

/** Every pool of the island's gardens, in the order of the lots. */
export const POOLS: readonly PoolFoot[] = LOTS.flatMap((lot) =>
	(lot.garden >= 0 ? (GARDEN_POOLS[lot.garden] ?? []) : []).map((water) => ({
		lot,
		water,
		level: lot.y + water.level,
	})),
);

/** Each pool's turned frame and its paving's reach, worked out once for the plan's searches. */
const poolFrames = POOLS.map((pool) => {
	const [c, s] = [Math.cos(pool.lot.yaw), Math.sin(pool.lot.yaw)];
	const { x0, x1, z0, z1 } = pool.water;
	return {
		...pool,
		c,
		s,
		reach: Math.max(Math.abs(x0), Math.abs(x1), Math.abs(z0), Math.abs(z1)) + POOL_PAVING,
	};
});

/** Whether a place lies in a pool's water or on the stone deck that runs around it. */
function onPool(x: number, z: number): boolean {
	for (const { lot, water, c, s, reach } of poolFrames) {
		const [dx, dz] = [x - lot.x, z - lot.z];
		if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
		const u = dx * c - dz * s;
		const v = dx * s + dz * c;
		if (
			u >= water.x0 - POOL_PAVING &&
			u <= water.x1 + POOL_PAVING &&
			v >= water.z0 - POOL_PAVING &&
			v <= water.z1 + POOL_PAVING
		)
			return true;
	}
	return false;
}

/**
 * Whether a place lies in water, or on ground that water keeps wet, where no plant, parasol or
 * prop stands: the sea and the harbour's basin, the beach's wet sand, each pool's basin with its
 * stone deck, and the square's fountain basin.
 */
export function inWater(x: number, z: number): boolean {
	if (hypot(x - FOUNTAIN_WATER.x, z - FOUNTAIN_WATER.z) < FOUNTAIN_WATER.basin) return true;
	const y = groundHeight(x, z);
	if (y < SEA_LEVEL) return true;
	if (y < SEA_LEVEL + WET_SAND && sandAt(x, z) > 0.05) return true;
	return onPool(x, z);
}

/** The meters of terrace wall to each olive, and the least gap between them, in meters. */
const TERRACE_OLIVE_RUN = 4.5;
const TERRACE_OLIVE_GAP = 3.8;

/** The shortest joined run of terrace wall that stands, in meters. */
const SHORTEST_TERRACE = 12;

/** The stretches of the joined runs of terrace wall that reach the shortest length. */
function longTerraceChains(stretches: readonly TerraceWall[]): TerraceWall[] {
	const parent = stretches.map((_, k) => k);
	const root = (k: number): number => {
		let at = k;
		while (parent[at] !== at) {
			parent[at] = parent[parent[at] as number] as number;
			at = parent[at] as number;
		}
		return at;
	};
	// Two stretches join where their ends meet, at the same height.
	const ends = new Map<string, number>();
	stretches.forEach(({ ax, ay, az, bx, bz }, k) => {
		for (const [x, z] of [
			[ax, az],
			[bx, bz],
		] as const) {
			const key = `${Math.round(x * 2)},${Math.round(z * 2)},${Math.round(ay * 10)}`;
			const other = ends.get(key);
			if (other === undefined) ends.set(key, k);
			else parent[root(k)] = root(other);
		}
	});
	const lengths = new Map<number, number>();
	stretches.forEach(({ ax, az, bx, bz }, k) => {
		const r = root(k);
		lengths.set(r, (lengths.get(r) ?? 0) + hypot(bx - ax, bz - az));
	});
	return stretches.filter((_, k) => (lengths.get(root(k)) as number) >= SHORTEST_TERRACE);
}

/**
 * Lays the terraces' walls: each cell of a grid adds the contour lines that cross it on a worked
 * slope. A stretch keeps clear of roads and plots, and of ground too steep to hold a level step. An
 * olive stands every few stretches, a little behind the wall.
 */
function layTerraces(): { walls: TerraceWall[]; olives: [number, number][] } {
	const natural = naturalGrid();
	const stretches: TerraceWall[] = [];
	const step = 4;
	const count = Math.floor(GROUND / step);
	let spare = 0;
	for (let j = 0; j < count; j++)
		for (let i = 0; i < count; i++) {
			const [x, z] = [i * step - GROUND / 2, j * step - GROUND / 2];
			const [h0, h1, h2, h3] = [
				read(natural, x, z),
				read(natural, x + step, z),
				read(natural, x + step, z + step),
				read(natural, x, z + step),
			];
			const [lo, hi] = [Math.min(h0, h1, h2, h3), Math.max(h0, h1, h2, h3)];
			if (lo < 6 || hi - lo < 0.25 || !workedAt(x + step / 2, z + step / 2)) continue;
			for (
				let level = Math.ceil(lo / TERRACE_RISE) * TERRACE_RISE;
				level < hi;
				level += TERRACE_RISE
			) {
				const crossings: [number, number][] = [];
				const edge = (a: number, b: number, ax: number, az: number, bx: number, bz: number) => {
					if (a < level === b < level) return;
					const t = (level - a) / (b - a);
					crossings.push([ax + (bx - ax) * t, az + (bz - az) * t]);
				};
				edge(h0, h1, x, z, x + step, z);
				edge(h1, h2, x + step, z, x + step, z + step);
				edge(h2, h3, x + step, z + step, x, z + step);
				edge(h3, h0, x, z + step, x, z);
				const [p, q] = crossings as [[number, number] | undefined, [number, number] | undefined];
				if (!p || !q) continue;
				const [mx, mz] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
				if (read(edgeGrid, mx, mz) < 5 || inPlot(mx, mz) || slopeAt(mx, mz) > 1.3) continue;
				// Where a road's or a plot's bank has moved the ground, no terrace wall stands.
				if (Math.abs(groundHeight(mx, mz) - level) > TERRACE_RISE) continue;
				stretches.push({
					ax: p[0],
					ay: level - TERRACE_RISE * 0.4,
					az: p[1],
					bx: q[0],
					by: level - TERRACE_RISE * 0.4,
					bz: q[1],
				});
			}
		}
	// A short piece of wall reads as a stray stub, so only the joined runs of some length stand.
	const walls = longTerraceChains(stretches);
	// An olive stands every few stretches, a little behind the wall.
	const olives: [number, number][] = [];
	for (const { ax, az, bx, bz } of walls) {
		spare += hypot(bx - ax, bz - az);
		if (spare > TERRACE_OLIVE_RUN) {
			spare = 0;
			olives.push([(ax + bx) / 2, (az + bz) / 2]);
		}
	}
	return { walls, olives };
}

/** The share of a village's ground that holds an olive in place of the forest. */
const VILLAGE_OLIVES = 0.5;
/** Around each tower, the knob planted close with trees, in meters from the tower and as a share of the village's radius, and the cypress among them. */
const KNOB_FROM = 11;
const KNOB_REACH = 0.8;
const KNOB_CYPRESS = 0.22;
const KNOB_GAP = 2.8;
/** The steepest ground north of the ridge that holds forest, as a rise over a run. */
const NORTH_FOREST_SLOPE = 4.5;

/** The height of a fold of the land that counts in full as a gully or a ridge, in meters. */
const FOLD_DEPTH = 5;
/** How far a fold is read across, in meters. */
const FOLD_RUN = 30;
/** How high the land stands around a place, as the mean of four reads a fold's run away. */
const around = (natural: Float32Array, x: number, z: number) =>
	(read(natural, x + FOLD_RUN, z) +
		read(natural, x - FOLD_RUN, z) +
		read(natural, x, z + FOLD_RUN) +
		read(natural, x, z - FOLD_RUN)) /
	4;
/** The land's fold at a place: above 0 in a gully and below it on a ridge, 1 at a full fold's depth. */
const foldAt = (natural: Float32Array, x: number, z: number) =>
	(around(natural, x, z) - read(natural, x, z)) / FOLD_DEPTH;

/** The steepest ground south of the ridge that holds forest, as a rise over a run. */
const FOREST_SLOPE = 2.6;
/** How far down the slope from a hillside house tall trees keep off, in meters, so it shows from the sea. */
const VIEW_RUN = 20;
/** The height from which a house stands on the hillside, and keeps its view, in meters. */
const VIEW_FROM = 25;

/** Marks the cells that hold a terrace's wall or stand within a few meters of one. */
function markTerraced(walls: readonly TerraceWall[]): Uint8Array {
	const terraced = new Uint8Array(SIDE * SIDE);
	for (const { ax, az } of walls) {
		const [ci, cj] = [toCell(ax), toCell(az)];
		for (let j = cj - 3; j <= cj + 3; j++)
			for (let i = ci - 3; i <= ci + 3; i++) terraced[cellAt(i, j)] = 1;
	}
	return terraced;
}
const terracedAt = (x: number, z: number) => terraced[cellAt(toCell(x), toCell(z))] === 1;

/** Marks the cells on the downhill side of each hillside house, where tall trees would hide it. */
function markViewed(): Uint8Array {
	const natural = naturalGrid();
	const viewed = new Uint8Array(SIDE * SIDE);
	for (const lot of LOTS) {
		if (lot.y < VIEW_FROM) continue;
		const e = 6;
		const [gx, gz] = [
			read(natural, lot.x + e, lot.z) - read(natural, lot.x - e, lot.z),
			read(natural, lot.x, lot.z + e) - read(natural, lot.x, lot.z - e),
		];
		const length = hypot(gx, gz) || 1;
		const [dx, dz] = [-gx / length, -gz / length];
		const wide = lot.plot[0] + 4;
		for (let run = 0; run <= VIEW_RUN + lot.plot[2]; run += CELL)
			for (let w = -wide; w <= wide; w += CELL) {
				const [i, j] = [toCell(lot.x + dx * run - dz * w), toCell(lot.z + dz * run + dx * w)];
				if (i >= 0 && j >= 0 && i < SIDE && j < SIDE) viewed[cellAt(i, j)] = 1;
			}
	}
	return viewed;
}
const inView = (x: number, z: number) =>
	viewed[cellAt(toCell(x), toCell(z))] === 1 || inParkView(x, z);

/** The most trees that the plan places, for the highest preset. */
export const MOST_TREES = 60000;
/** How far a tree's trunk stands from a terrace wall, and the side of the grid of those walls, in meters. */
const TRUNK_CLEAR = 0.8;
const WALL_GRID = 8;
/** The slope past which the golf course's ground grows scrub, as rise over run. */
const BANK_SCRUB = 0.26;
/** How far a tree's trunk stands from a bunker's edge, in meters. */
const BUNKER_CLEAR = 4;

/** The places that a hole may hold a bunker: x, z, radius and turn. */
export function bunkerSpots(
	stations: readonly (readonly [number, number, number])[],
): readonly (readonly [number, number, number, number])[] {
	const end = stations[stations.length - 1] as readonly [number, number, number];
	const first = stations[0] as readonly [number, number, number];
	const mid = stations[Math.floor(stations.length / 2)] as readonly [number, number, number];
	const [gx, gz] = [GOLF.x + end[0], GOLF.z + end[1]];
	const [dx, dz] = [end[0] - first[0], end[1] - first[1]];
	const length = hypot(dx, dz);
	const [nx, nz] = [-dz / length, dx / length];
	return [
		[gx + nx * 21, gz + nz * 21, 7.5, 0.4],
		[gx - nx * 20 - (dx / length) * 6, gz - nz * 20 - (dz / length) * 6, 8.5, 1.1],
		[GOLF.x + mid[0] + nx * (mid[2] + 6), GOLF.z + mid[1] + nz * (mid[2] + 6), 9, 2],
		[GOLF.x + mid[0] - nx * (mid[2] + 6) + 16, GOLF.z + mid[1] - nz * (mid[2] + 6), 7.5, 0.7],
	];
}

/** Whether a place lies in or beside a bunker, where no tree stands. */
function inBunker(x: number, z: number): boolean {
	return HOLES.some((stations) =>
		bunkerSpots(stations).some(([bx, bz, r]) => hypot(x - bx, z - bz) < r * 1.4 + BUNKER_CLEAR),
	);
}

/** The terrace walls by a coarse grid, for the search of the nearest, made when the plan is grown. */
let wallsByCell = new Map<number, TerraceWall[]>();

/** Lists the terrace walls by a coarse grid. */
function listWalls(walls: readonly TerraceWall[]): Map<number, TerraceWall[]> {
	const cells = new Map<number, TerraceWall[]>();
	for (const wall of walls) {
		const steps = Math.ceil(hypot(wall.bx - wall.ax, wall.bz - wall.az) / WALL_GRID);
		for (let t = 0; t <= steps; t++) {
			const key = lookupKey(
				wall.ax + ((wall.bx - wall.ax) * t) / steps,
				wall.az + ((wall.bz - wall.az) * t) / steps,
			);
			const list = cells.get(key);
			if (!list) cells.set(key, [wall]);
			else if (!list.includes(wall)) list.push(wall);
		}
	}
	return cells;
}

/** The terrace wall nearest a place, within a cell of the search's grid: how far it lies, and which way. */
function nearestTerraceWall(x: number, z: number): { d: number; nx: number; nz: number } {
	// Scalars, not objects and pairs, so a search for each of the tens of thousands of trees makes
	// one object, its answer.
	let bestD = Number.POSITIVE_INFINITY;
	let bestX = 0;
	let bestZ = 0;
	for (let i = -1; i <= 1; i++)
		for (let j = -1; j <= 1; j++) {
			const walls = wallsByCell.get(lookupKey(x + i * LOOKUP, z + j * LOOKUP));
			if (!walls) continue;
			for (const w of walls) {
				const dx = w.bx - w.ax;
				const dz = w.bz - w.az;
				const t = Math.max(
					0,
					Math.min(1, ((x - w.ax) * dx + (z - w.az) * dz) / (dx * dx + dz * dz || 1)),
				);
				const ox = x - w.ax - dx * t;
				const oz = z - w.az - dz * t;
				const d = hypot(ox, oz);
				if (d < bestD) {
					bestD = d;
					bestX = d ? ox / d : 0;
					bestZ = d ? oz / d : 0;
				}
			}
		}
	return { d: bestD, nx: bestX, nz: bestZ };
}

/** How far from a terrace wall the soil and the old leaves that gather at it reach, in meters. */
const WALL_FOOT = 1.8;

/** How much dark soil lies at the foot of a terrace's wall, from 0 away from it to 1 beside it. */
export function terraceFoot(x: number, z: number): number {
	growPlan();
	if (!terracedAt(x, z)) return 0;
	return Math.max(0, 1 - nearestTerraceWall(x, z).d / WALL_FOOT);
}

/** A place moved just clear of the terrace wall it stands on, so a tree's trunk does not rise through it. */
function offTerraceWall(x: number, z: number): readonly [number, number] {
	const { d, nx, nz } = nearestTerraceWall(x, z);
	if (d >= TRUNK_CLEAR) return [x, z];
	// A place on the wall's own line goes to the side that lies lower, the terrace in front of the wall.
	const [ax, az] = nx === 0 && nz === 0 ? [1, 0] : [nx, nz];
	const push = TRUNK_CLEAR * 1.5 - d;
	return [x + ax * push, z + az * push];
}

/**
 * The view from above the hill park: over its gazebo and down the slope to the town and the bay, framed
 * by the trees on each side. The eye, the way it looks in x and z, and how far and how wide the clearing
 * runs, in meters.
 */
export const PARK_VIEW = {
	x: -57,
	z: -260,
	dx: 0.48,
	dz: 0.877,
	reach: 170,
	near: 6,
	spread: 0.2,
} as const;

/** Whether a place lies on the sight line from above the hill park, where no tree stands. */
function inParkSightLine(x: number, z: number): boolean {
	const { x: ex, z: ez, dx, dz, reach, near, spread } = PARK_VIEW;
	const along = (x - ex) * dx + (z - ez) * dz;
	if (along < -6 || along > reach) return false;
	return Math.abs((x - ex) * dz - (z - ez) * dx) < near + Math.max(0, along) * spread;
}

/**
 * The trees that stand beside the tour's way down to the coast road and along it: the place of each in
 * x and z, and the largest size it grows to, so that the camera passes its crown and not through it.
 */
const TRIMMED: readonly (readonly [x: number, z: number, scale: number])[] = [
	[68.5, -497.2, 1.44],
	[80.2, -490.3, 1.22],
	[246.2, -469.8, 0.88],
	[429.3, -343, 0.82],
	[151, -465.6, 1.15],
	[152.1, -477.9, 1.08],
	[332.7, -418.5, 1.17],
	[234.2, -473.7, 0.7],
	[110.6, -487.8, 0.85],
	[143.5, -480.5, 1.42],
	[146.8, -477.8, 0.95],
	[203.3, -482.9, 1.65],
	[281.1, -454.6, 1.3],
	[296.7, -441.7, 0.9],
	[323.7, -427.1, 1.65],
	[354.2, -71.6, 0.82],
	[405.9, -104.2, 0.68],
	[83.7, 93, 1.2],
];

/** The size of a tree at a place, held down where the tour passes its crown. */
function trimmed(x: number, z: number, scale: number): number {
	for (const [tx, tz, most] of TRIMMED)
		if (Math.abs(x - tx) < 0.5 && Math.abs(z - tz) < 0.5) return Math.min(scale, most);
	return scale;
}

/** How far from a trunk's middle its root flare reaches for each kind, in meters at a scale of 1. */
const ROOTS = [0.3, 0.55, 0.45, 0.9] as const;
/** How far under the ground a tree stands on the flat, and how far the ground may fall away under its foot, in meters. */
const TREE_SUNK = 0.15;
const TREE_FALL_MOST = 2.8;
/** How much deeper a tree stands for each meter that the ground falls away under its foot. */
const TREE_SLOPE_SUNK = 0.4;

/**
 * The height at which a tree stands: under the lowest ground around its root flare, so on a slope
 * the downhill side of the trunk still grows from the soil.
 */
export function treeFoot(kind: number, x: number, z: number, scale: number): number {
	const reach = (ROOTS[kind] ?? ROOTS[OAK]) * scale;
	const middle = groundHeight(x, z);
	let least = middle;
	for (const ring of [0.6 * reach, 1.15 * reach])
		for (let k = 0; k < 12; k++) {
			const a = (k / 12) * Math.PI * 2;
			least = Math.min(least, groundHeight(x + Math.cos(a) * ring, z + Math.sin(a) * ring));
		}
	return least - TREE_SUNK - (middle - least) * TREE_SLOPE_SUNK;
}

/** Whether the ground falls away too steeply under a tree's foot for the tree to stand there. */
const tooSteep = (x: number, z: number, foot: number): boolean =>
	groundHeight(x, z) - foot > TREE_FALL_MOST * (1 + TREE_SLOPE_SUNK) + TREE_SUNK;

/** Places the trees, with an olive near each of the terraces' olive places. */
function placeTrees(terraceOlives: readonly (readonly [number, number])[]): TreeSpot[] {
	const natural = naturalGrid();
	// Each group of trees draws from a seed of its own place, so a change to a house moves the trees
	// beside it and no others.
	let next = random(631);
	const seedAt = (a: number, b: number) => {
		next = random(Math.imul(Math.round(a), 73856093) ^ Math.imul(Math.round(b), 19349663));
	};
	const spots: TreeSpot[] = [];
	const near = new Map<number, TreeSpot[]>();
	const SIZE = [
		[0.85, 1.35],
		[0.85, 1.3],
		[0.8, 1.2],
		[1.15, 1.85],
	] as const;
	const add = (kind: number, x: number, z: number, gap: number): boolean => {
		if (spots.length >= MOST_TREES || open(x, z)) return false;
		if (kind !== OLIVE && inView(x, z)) return false;
		if (inParkSightLine(x, z)) return false;
		if (read(edgeGrid, x, z) < 1.1 || inPlot(x, z) || inBunker(x, z)) return false;
		if (nearestTerraceWall(x, z).d < TRUNK_CLEAR) return false;
		const y = groundHeight(x, z);
		if (y < 2 || slopeAt(x, z) > 5) return false;
		if (inWater(x, z)) return false;
		for (let i = -1; i <= 1; i++)
			for (let j = -1; j <= 1; j++)
				for (const s of near.get(lookupKey(x + i * LOOKUP, z + j * LOOKUP)) ?? [])
					if (hypot(x - s.x, z - s.z) < gap) return false;
		const size = SIZE[kind as 0];
		const own = random(
			Math.imul(Math.round(x * 10), 83492791) ^ Math.imul(Math.round(z * 10), 2654435),
		);
		const turn = own() * Math.PI * 2;
		const scale = trimmed(x, z, size[0] + (size[1] - size[0]) * own());
		const foot = treeFoot(kind, x, z, scale);
		if (tooSteep(x, z, foot)) return false;
		const spot = { kind, x, y: foot, z, turn, scale };
		spots.push(spot);
		const key = lookupKey(x, z);
		const list = near.get(key);
		if (list) list.push(spot);
		else near.set(key, [spot]);
		return true;
	};
	// Big shade trees stand in the square's beds, and cypresses at the church's sides.
	for (const [ox, oz, scale] of [
		[-13, -5, 1.45],
		[13, -6, 1.5],
		[-14, 11, 1.35],
		[14, 11, 1.4],
	] as const)
		spots.push({
			kind: OAK,
			x: SQUARE.x + ox,
			y: groundHeight(SQUARE.x + ox, SQUARE.z + oz) - 0.1,
			z: SQUARE.z + oz,
			turn: next() * 6.3,
			scale,
		});
	for (const side of [-1, 1])
		for (const k of [0, 1, 2]) {
			const [x, z] = [CHURCH_AT.x + side * 16.5, CHURCH_AT.z + 8 - k * 7];
			spots.push({
				kind: CYPRESS,
				x,
				y: treeFoot(CYPRESS, x, z, 1.1),
				z,
				turn: next() * 6.3,
				scale: 1.1,
			});
		}
	// The houses have their own trees just outside their walls, the tall ones at the back corners.
	for (const lot of LOTS) {
		if (lot.garden < 0) continue;
		seedAt(lot.x * 100, lot.z * 100);
		const [w, back] = lot.plot;
		const pick = next();
		if (pick < 0.55) {
			const side = next() < 0.5 ? 1 : -1;
			for (const v of [-back - 3, -back + 1, lot.plot[2] - 3]) {
				const [x, z] = inWorld(lot, side * (w + 3.2), v);
				add(CYPRESS, x, z, 3.2);
			}
		} else {
			const [x, z] = inWorld(lot, (next() - 0.5) * w * 2, -back - 5);
			add(next() < 0.5 ? OLIVE : OAK, x, z, 6);
		}
	}
	for (const [x, z] of terraceOlives) {
		seedAt(x * 100, z * 100);
		const [ox, oz] = offTerraceWall(x + (next() - 0.5) * 1.2, z + (next() - 0.5) * 1.2);
		add(OLIVE, ox, oz, TERRACE_OLIVE_GAP);
	}
	// Strands of dark cypress stand across the settled slopes.
	for (let group = 0; group < 90 && spots.length < MOST_TREES; group++) {
		seedAt(group, 1);
		const x = (next() * 2 - 1) * 680;
		const z = -60 - next() * 360;
		if (inland(x, z) < 30) continue;
		const a = next() * Math.PI * 2;
		const size = 10 + Math.floor(next() * 20);
		for (let k = 0; k < size; k++) {
			const line = (k % 7) * 4.2;
			const row = Math.floor(k / 7) * 4.5;
			add(
				CYPRESS,
				x + Math.cos(a) * line - Math.sin(a) * row,
				z + Math.sin(a) * line + Math.cos(a) * row,
				3,
			);
		}
	}
	// Cypresses line stretches of the lanes.
	for (const road of ROADS) {
		if (townShare((road.points[0] as RoadPoint).x, (road.points[0] as RoadPoint).z) > 0.5) continue;
		for (let k = 2; k + 2 < road.points.length; k += 2) {
			const p = road.points[k] as RoadPoint;
			const q = road.points[k + 2] as RoadPoint;
			if (clumps.fbm2(p.x * 0.014 + 40, p.z * 0.014, 2) < 0.14) continue;
			const along = Math.atan2(q.z - p.z, q.x - p.x);
			const off = road.half + 3.2;
			add(CYPRESS, p.x + Math.sin(along) * off, p.z - Math.cos(along) * off, 5);
		}
	}
	// Umbrella pines stand along the coast and around the bay, in loose groups, with belts on the golf.
	for (let i = -130; i <= 130; i++)
		for (let j = -90; j <= 90; j++) {
			seedAt(i + 1000, j);
			const x = i * 8 + (next() - 0.5) * 6;
			const z = j * 8 + (next() - 0.5) * 6;
			const d = inland(x, z);
			if (d < 8) continue;
			const golf = golfShare(x, z) > 0.02;
			if (golf) {
				if (next() < 0.45) add(next() < 0.35 ? UMBRELLA : next() < 0.6 ? CYPRESS : OAK, x, z, 10);
				continue;
			}
			const bay =
				Math.abs(hypot(x - BAY.x, z - BAY.z) - BAY.radius - 90) < 28 && beachShare(x, z) > 0.1;
			if (bay || (d < 70 && clumps.fbm2(x * 0.014 + 60, z * 0.014, 2) > 0.12 && next() < 0.6))
				add(UMBRELLA, x, z, 15);
		}
	// The town's yards hold a tree among the houses.
	for (let i = -40; i <= 22; i++)
		for (let j = 6; j <= 34; j++) {
			seedAt(i + 2000, j);
			const [x, z] = [i * 10 + (next() - 0.5) * 7, j * 10 + (next() - 0.5) * 7];
			if (townShare(x, z) > 0.2 && next() < 0.8)
				add(next() < 0.25 ? CYPRESS : next() < 0.5 ? OLIVE : OAK, x, z, 5);
		}
	// A closed forest of dark oak and cypress fills all the rest of the land above the town, with a
	// small clearing here and there. It reaches every place once, by a jittered grid.
	const across = 4.2;
	for (let i = -190; i <= 190; i++)
		for (let j = -143; j <= 126; j++) {
			seedAt(i + 3000, j);
			const x = i * across + (next() - 0.5) * 3.4;
			const z = j * across + (next() - 0.5) * 3.4;
			if (inland(x, z) < 9 || townShare(x, z) > 0.12 || golfShare(x, z) > 0.02) continue;
			if (onOutcrop(x, z) && next() < 0.85) continue;
			// A village stands in the open, with only a tree here and there among its houses. The knob under
			// its tower is wooded, so it reads as a green crown and not as bare earth.
			if (onHilltop(x, z)) {
				const pick = next();
				const onKnob = VILLAGES.some(([vx, vz, , radius]) => {
					const r = hypot(x - vx, z - vz);
					return r > KNOB_FROM && r < radius * KNOB_REACH;
				});
				if (onKnob) add(pick < KNOB_CYPRESS ? CYPRESS : OLIVE, x, z, KNOB_GAP);
				else if (pick < VILLAGE_OLIVES) add(OLIVE, x, z, 4.5);
				continue;
			}
			if (terracedAt(x, z) && next() < 0.97) continue;
			// The forest stands on all but the steepest rock, with a clearing only here and there.
			const north = northOfRidge(x, z);
			if (slopeAt(x, z) > (north ? NORTH_FOREST_SLOPE : FOREST_SLOPE)) continue;
			if (!north && clumps.fbm2(x * 0.03 + 9, z * 0.03, 2) > 0.48) continue;
			const dark = clumps.fbm2(x * 0.018, z * 0.018 + 70, 2);
			const pick = next();
			const high = naturalHeight(x, z);
			// Dark cypress fills the gullies, and paler olive covers the ridges.
			const fold = foldAt(natural, x, z);
			const cypressShare = Math.max(
				0.05,
				Math.min(0.85, (dark > 0.08 ? 0.45 : high > 90 ? 0.22 : 0.1) + fold),
			);
			const oliveShare = Math.max(0, Math.min(0.5, -fold * 0.8));
			if (pick < cypressShare) add(CYPRESS, x, z, 2.6);
			else if (pick < cypressShare + oliveShare) add(OLIVE, x, z, 4.5);
			else add(OAK, x, z, 3.4);
		}
	return spots;
}

/** The side of a cell of the far canopy's grid, in meters, and how far from a house's plot it stays. */
const FILL_CELL = 5;

/**
 * The far canopy: trees that show only from afar, as cards, so the slopes read as closed forest from
 * above for little cost. Close up, the plan's full trees stand on their own. Below a house on a hillside
 * only low ones stand, so its roof still shows from the sea.
 */
function placeFills(): TreeSpot[] {
	const natural = naturalGrid();
	const next = random(733);
	const spots: TreeSpot[] = [];
	const across = Math.ceil(GROUND / 2 / FILL_CELL);
	for (let i = -across; i <= across; i++)
		for (let j = -across; j <= across; j++) {
			const x = i * FILL_CELL + (next() - 0.5) * 5;
			const z = j * FILL_CELL + (next() - 0.5) * 5;
			const pick = next();
			const turn = next() * Math.PI * 2;
			const size = next();
			if (inland(x, z) < 10 || townShare(x, z) > 0.12 || golfShare(x, z) > 0.02) continue;
			if (open(x, z) || inPlot(x, z) || terracedAt(x, z) || read(edgeGrid, x, z) < 2.5) continue;
			const y = groundHeight(x, z);
			if (y < 2 || slopeAt(x, z) > 4.5 || onHilltop(x, z)) continue;
			if (inWater(x, z)) continue;
			const fold = foldAt(natural, x, z);
			const kind = pick < 0.2 + fold * 0.6 ? CYPRESS : pick > 0.85 + fold ? OLIVE : OAK;
			if (inParkSightLine(x, z)) continue;
			const low = inView(x, z);
			const grown = low ? OLIVE : kind;
			const scale = trimmed(x, z, low ? 0.8 : 1 + size * 0.5);
			const foot = treeFoot(grown, x, z, scale);
			if (tooSteep(x, z, foot)) continue;
			spots.push({ kind: grown, x, y: foot, z, turn, scale });
		}
	return spots;
}

/** The parts of a meter that tell two places apart, and the salt of the share that stands. */
const STAND_GRAIN = 64;
const STAND_SALT = 311;

/** The share of the plan above which a place's plant stands, from 0 to 1, by a hash of the place. */
export function standsFrom({ x, z }: { readonly x: number; readonly z: number }): number {
	return hash01(Math.round(x * STAND_GRAIN), Math.round(z * STAND_GRAIN), STAND_SALT);
}

/**
 * The spots that stand at a share of the plan, each by a hash of its place. So a larger share keeps
 * every spot of a smaller one and quality levels only ever add trees, and a change in one part of the
 * island leaves the rest as it is.
 */
export function standing<T extends { readonly x: number; readonly z: number }>(
	spots: readonly T[],
	share: number,
): T[] {
	return spots.filter((spot) => standsFrom(spot) < share);
}

/** How far a house's door may stand from a road's edge with no strip drawn between them, in meters. */
export const HOUSE_ON_ROAD = 3;

/** A house's door: the middle of the front of its house. */
export function doorOf(lot: Lot): { x: number; z: number } {
	const depth = (HOUSE_KINDS[lot.kind] as (typeof HOUSE_KINDS)[number]).half[1];
	return { x: lot.x + Math.sin(lot.yaw) * depth, z: lot.z + Math.cos(lot.yaw) * depth };
}

/**
 * The drawn strip from a house's road to its door, as points from the road's edge, or undefined for an
 * attached house whose door opens on the road. Every house of the country has one, and so has an
 * attached house set back from its road.
 */
export function wayOf(lot: Lot): { x: number; y: number; z: number }[] | undefined {
	const door = doorOf(lot);
	if (lot.garden < 0 && roadEdge(door.x, door.z) <= HOUSE_ON_ROAD) return undefined;
	const run = hypot(door.x - lot.gate.x, door.z - lot.gate.z) || 1;
	const t = Math.min(0.9, (lot.road.half + 0.5) / run);
	return [
		{
			x: lot.gate.x + (door.x - lot.gate.x) * t,
			y: lot.gate.y + (lot.y - lot.gate.y) * t,
			z: lot.gate.z + (door.z - lot.gate.z) * t,
		},
		{ x: (door.x + lot.gate.x) / 2, y: (lot.y + lot.gate.y) / 2, z: (door.z + lot.gate.z) / 2 },
		{ x: door.x, y: lot.y, z: door.z },
	];
}

/** The cells of the ground's canopy grid, in meters, and how many trees close a cell. */
const CANOPY_CELL = 8;
const CANOPY_FULL = 1.2;
/** How much an olive counts toward closing a cell of the canopy: its crown is small and open, so grass grows under it. */
const OLIVE_SHADE = 0.15;
const CANOPY_SIDE = Math.ceil(GROUND / CANOPY_CELL) + 1;

/** How much of the ground at each cell lies under the trees given, from 0 to 1, spread a little. */
function shadeCanopy(lists: readonly (readonly TreeSpot[])[]): Float32Array {
	const count = new Float32Array(CANOPY_SIDE * CANOPY_SIDE);
	const cell = (v: number) => Math.round((v + GROUND / 2) / CANOPY_CELL);
	for (const list of lists)
		for (const { x, z, kind } of list) {
			const at = cell(z) * CANOPY_SIDE + cell(x);
			count[at] = (count[at] ?? 0) + (kind === OLIVE ? OLIVE_SHADE : 1);
		}
	const out = new Float32Array(count.length);
	for (let j = 1; j + 1 < CANOPY_SIDE; j++)
		for (let i = 1; i + 1 < CANOPY_SIDE; i++) {
			let sum = 0;
			for (let b = -1; b <= 1; b++)
				for (let a = -1; a <= 1; a++) sum += count[(j + b) * CANOPY_SIDE + i + a] as number;
			out[j * CANOPY_SIDE + i] = Math.min(1, sum / 9 / CANOPY_FULL);
		}
	return out;
}

/** How much of the ground at a point lies under trees, from 0 to 1. */
export function canopyAt(x: number, z: number): number {
	const { canopy } = growPlan();
	const u = Math.min(CANOPY_SIDE - 1.001, Math.max(0, (x + GROUND / 2) / CANOPY_CELL));
	const v = Math.min(CANOPY_SIDE - 1.001, Math.max(0, (z + GROUND / 2) / CANOPY_CELL));
	// Scalars, not destructured pairs, so a read in every frame makes no array.
	const i = Math.floor(u);
	const j = Math.floor(v);
	const s = u - i;
	const t = v - j;
	const at = j * CANOPY_SIDE + i;
	const top = (canopy[at] as number) * (1 - s) + (canopy[at + 1] as number) * s;
	const bottom =
		(canopy[at + CANOPY_SIDE] as number) * (1 - s) + (canopy[at + CANOPY_SIDE + 1] as number) * s;
	return top * (1 - t) + bottom * t;
}

/** How far from a road the bushes that people planted reach, in meters. */
const ROADSIDE = 5;

/** Places the shrubs of the plots and the roadsides, and the wild scrub of the open ground. */
function placeShrubs(): ShrubSpot[] {
	const next = random(211);
	const spots: ShrubSpot[] = [];
	const add = (x: number, z: number, scale: number, wild: boolean) => {
		if (read(edgeGrid, x, z) < 0.8 || inland(x, z) < 5) return;
		// The bathers' sand stays bare: the beds stand there, and no bush roots in it.
		if (inWater(x, z) || sandAt(x, z) > 0.05) return;
		spots.push({ x, y: groundHeight(x, z) - 0.1, z, scale, wild });
	};
	for (const lot of LOTS) {
		const [w, back, front] = lot.plot;
		if (lot.garden < 0) continue;
		const [hw, hd] = (HOUSE_KINDS[lot.kind] as (typeof HOUSE_KINDS)[number]).half;
		// Bushes run along the plot's walls and gather by the house.
		const count = 5 + Math.floor(next() * 7);
		for (let k = 0; k < count; k++) {
			const onSide = next() < 0.5;
			const u = onSide ? (next() < 0.5 ? -1 : 1) * (w - 1) : (next() * 2 - 1) * (w - 1);
			const v = onSide ? -back + next() * (back + front) : next() < 0.6 ? -back + 1 : front - 1;
			if (Math.abs(u) < hw + 0.8 && Math.abs(v) < hd + 0.8) continue;
			const [x, z] = inWorld(lot, u, v);
			add(x, z, 0.6 + next() * 0.9, false);
		}
	}
	// Scrub holds the golf course's bank, where no turf lies.
	for (let i = 0; i <= 80; i++)
		for (let j = 0; j <= 80; j++) {
			const [x, z] = [
				GOLF.x - 200 + i * 5 + (next() - 0.5) * 4,
				GOLF.z - 200 + j * 5 + (next() - 0.5) * 4,
			];
			const scale = 0.9 + next() * 1.1;
			if (golfShare(x, z) > 0.02 && slopeAt(x, z) > BANK_SCRUB) add(x, z, scale, true);
		}
	// The town's yards fill with shrubs between the houses.
	for (let i = -70; i <= 40; i++)
		for (let j = 12; j <= 56; j++) {
			const [x, z] = [i * 5 + (next() - 0.5) * 4, j * 5 + (next() - 0.5) * 4];
			if (townShare(x, z) < 0.15 || inPlot(x, z) || inCore(x, z) || read(edgeGrid, x, z) < 1.5)
				continue;
			if (next() < 0.55) add(x, z, 0.8 + next() * 1.1, false);
		}
	// Scrub grows along the lanes and thick under the forest's edge, the coast's rocks and open ground.
	for (const road of ROADS)
		for (let k = 3; k + 1 < road.points.length; k += 2) {
			const p = road.points[k] as RoadPoint;
			const q = road.points[k + 1] as RoadPoint;
			if (townShare(p.x, p.z) > 0.4 || next() < 0.4) continue;
			const along = Math.atan2(q.z - p.z, q.x - p.x);
			const side = next() < 0.5 ? 1 : -1;
			const off = road.half + 2.4 + next() * 3;
			add(
				p.x - Math.sin(along) * side * off,
				p.z + Math.cos(along) * side * off,
				0.7 + next() * 1,
				false,
			);
		}
	for (let i = -130; i <= 130; i++)
		for (let j = -90; j <= 90; j++) {
			const x = i * 6 + (next() - 0.5) * 5;
			const z = j * 6 + (next() - 0.5) * 5;
			const d = inland(x, z);
			if (d < 6 || townShare(x, z) > 0.3 || golfShare(x, z) > 0.02 || open(x, z) || inPlot(x, z))
				continue;
			// Scrub gathers in drifts, with open ground between them.
			const drift = onHilltop(x, z)
				? 0.95
				: clumps.fbm2(x * 0.022 + 13, z * 0.022 + 5, 2) > 0.02
					? 0.75
					: 0.1;
			if (next() < drift) add(x, z, 0.8 + next() * 1.4, read(edgeGrid, x, z) > ROADSIDE);
		}
	return spots;
}

/** What the plan grows around its roads and plots: the terraces, the trees and the shrubs. */
interface Grown {
	readonly terraces: readonly TerraceWall[];
	readonly trees: readonly TreeSpot[];
	readonly fills: readonly TreeSpot[];
	readonly shrubs: readonly ShrubSpot[];
	/** How much of the ground at each cell of the canopy's grid lies under trees. */
	readonly canopy: Float32Array;
}
let grown: Grown | undefined;

/** Grows the plan the first time a reader asks, in the order each step reads the one before. */
function growPlan(): Grown {
	if (grown) return grown;
	bakeStored();
	taken = markPlots();
	const { walls, olives } = layTerraces();
	terraced = markTerraced(walls);
	viewed = markViewed();
	wallsByCell = listWalls(walls);
	const trees = placeTrees(olives);
	const fills = placeFills();
	grown = {
		terraces: walls,
		trees,
		fills,
		shrubs: placeShrubs(),
		canopy: shadeCanopy([trees, fills]),
	};
	return grown;
}

/** The dry stone walls of the terraces. */
export const terraceWalls = (): readonly TerraceWall[] => growPlan().terraces;
/** The trees. A preset draws a share of each. */
export const treeSpots = (): readonly TreeSpot[] => growPlan().trees;
/**
 * The far canopy: trees that show only from afar, as cards, so the slopes read as closed forest from
 * above for little cost. Close up, the plan's full trees stand on their own. Below a house on a
 * hillside only low ones stand, so its roof still shows from the sea.
 */
export const fillSpots = (): readonly TreeSpot[] => growPlan().fills;
/** The shrubs and climbing flowers of the plots and the roadsides. */
export const shrubSpots = (): readonly ShrubSpot[] => growPlan().shrubs;

/** The fingerprint of the stored plan, which the plan tests and the browser test both hold it to. */
export const PLAN_FINGERPRINT = 4290548939;

/**
 * A number that changes with any road, house, tree, wall or sample of the ground, to the millimeter. A
 * test holds it, in Bun and in a browser, so the plan that the tests pass is the plan that the viewer sees.
 */
export function planFingerprint(): number {
	let hash = 2166136261;
	const add = (value: number) => {
		hash = Math.imul(hash ^ (Math.round(value * 1000) | 0), 16777619) >>> 0;
	};
	for (const { points, half } of ROADS) {
		add(half);
		for (const { x, y, z } of points) {
			add(x);
			add(y);
			add(z);
		}
	}
	for (const { x, y, z, yaw, kind, garden } of LOTS)
		for (const v of [x, y, z, yaw, kind, garden]) add(v);
	const { trees, fills, shrubs, terraces } = growPlan();
	for (const { kind, x, y, z } of [...trees, ...fills]) for (const v of [kind, x, y, z]) add(v);
	for (const { x, y, z } of shrubs) for (const v of [x, y, z]) add(v);
	for (const { ax, ay, az } of terraces) for (const v of [ax, ay, az]) add(v);
	for (let x = -880; x <= 880; x += 40)
		for (let z = -880; z <= 880; z += 40) add(groundHeight(x, z));
	return hash;
}
