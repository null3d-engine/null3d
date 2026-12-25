// The shape of the bare rock on the island's steep cuts, close to the roads: a skin of broken ledges
// over the ground's own surface. The ground is a height field, which cannot stand out over itself, and
// its maps stretch on a steep face. The skin turns each cut into beds of rock with upright faces and
// ledges between them. A script writes it to a model file (`tools/samples/island-cliffs.ts`), so a page
// loads the rock and never builds it. The plants that grow on the ledges read their places here.
import { Noise } from '../../lib/procedural';
import { GROUND, hypot, inland } from './island';
import { placeShare } from './objects';
import { groundHeight, inPlot, roadEdge, type ShrubSpot, slopeAt } from './plan';

const noise = new Noise(67);

/** The side of the square of ground that one mesh covers, in meters. */
const TILE = 48;
/** The side of its cells, in meters. */
const CELL = 0.75;
/** How far from a road's edge a cut still gets its skin, in meters. */
const FROM_ROAD = 22;
/** The slopes between which the ground turns from soil into bare rock. */
const SOIL = 1.1;
const ROCK = 1.35;
/** The distances from a wall at which the rock ends, thins and thins a little, in meters. */
const WALL_ROOM = [0.5, 1.5, 2.5] as const;
/** The height of a bed of rock, and the width of a block in it, in meters. */
const BED = 2.1;
const BLOCK = 2.7;
/** How upright a bed's face stands, from 0 for the slope of the ground to 1. */
const UPRIGHT = 0.85;
/** How far one block of a bed stands before the next at most, in meters. */
const STANDS_OUT = 0.7;
/** How deep the skin's edge lies in the soil, in meters. */
const BURIED = 0.3;
/** How far even the deepest rock stands in front of the ground, which is drawn in coarser facets, in meters. */
const CLEAR = 0.2;

/** From 0 at the first edge to 1 at the second, eased at both. */
function smoothstep(value: number, from: number, to: number): number {
	const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
	return t * t * (3 - 2 * t);
}

/** Tells whether a wall holds the bank within a reach in meters of a place. */
type Walled = (x: number, z: number, reach: number) => boolean;

/** How much of a place is a cut that wears the skin, from 0 to 1. `walled` says where walls hold the bank. */
export function bareness(x: number, z: number, walled: Walled): number {
	const slope = slopeAt(x, z);
	if (slope <= SOIL) return 0;
	const edge = roadEdge(x, z);
	if (edge > FROM_ROAD || inland(x, z) < 8 || inPlot(x, z) || walled(x, z, WALL_ROOM[0])) return 0;
	// The rock falls back to the soil over a few steps toward a wall, so no slab leans across the gap.
	const [near, far] = [walled(x, z, WALL_ROOM[1]) ? 0.4 : 1, walled(x, z, WALL_ROOM[2]) ? 0.75 : 1];
	return Math.min(near, far) * smoothstep(slope, SOIL, ROCK) * smoothstep(edge, 0.6, 2.2);
}

/**
 * How far the rock stands out of the ground's own slope at a place, in meters, and how high the place
 * lies in its bed, from 0 at the bed's foot to 1 at its ledge. The higher in the bed, the farther out,
 * so the bed's face stands nearly upright, and its top falls back to the foot of the next one.
 */
export function ledgeAt(x: number, y: number, z: number, slope: number): [number, number] {
	// The beds dip and wander, and each block of a bed stands out its own way.
	const rise = y / BED + 0.9 * noise.fbm2(x * 0.045, z * 0.045 + 5, 2) + x * 0.012;
	const bed = Math.floor(rise);
	const up = rise - bed;
	const bend = 0.4 * noise.fbm2(x * 0.5, z * 0.5 + bed, 2);
	const [i, j] = [
		Math.floor(x / BLOCK + bed * 0.37 + bend),
		Math.floor(z / BLOCK + bed * 0.61 + bend),
	];
	const own = placeShare(i * 3.7 + bed * 11.3, j * 5.1, 191);
	const upright = ((UPRIGHT * BED) / Math.max(slope, 1)) * up * (0.55 + 0.45 * own);
	return [upright + STANDS_OUT * own ** 1.5 + 0.05 * noise.fbm2(x * 0.9 + y, z * 0.9 - y, 2), up];
}

/** The skin over a place: where it stands, how bare the rock is there, and how high in its bed. */
function skinAt(
	x: number,
	z: number,
	bare: number,
): { at: readonly [number, number, number]; up: number } {
	const y = groundHeight(x, z);
	const [gx, gz] = [
		groundHeight(x + 1, z) - groundHeight(x - 1, z),
		groundHeight(x, z + 1) - groundHeight(x, z - 1),
	];
	const length = hypot(gx, gz) || 1;
	const [ledge, up] = ledgeAt(x, y, z, length / 2);
	const out = bare * (ledge + CLEAR) - (1 - bare) * BURIED;
	return { at: [x - (gx / length) * out, y - (1 - bare) * BURIED, z - (gz / length) * out], up };
}

/** One square of the skin. */
export interface CliffPatch {
	readonly positions: Float32Array;
	readonly normals: Float32Array;
	/** How bare the rock is, and how high in its bed. */
	readonly colors: Float32Array;
	readonly indices: Uint32Array;
}

/** One square of the skin from its lowest corner, or nothing where no cut lies in it. */
export function cliffPatch(
	x0: number,
	z0: number,
	side: number,
	walled: Walled,
): CliffPatch | undefined {
	// A row of cells past each edge only bends the normals, so neighboring squares shade as one.
	const [cells, across] = [Math.round(side / CELL), Math.round(side / CELL) + 3];
	const share = new Float32Array(across * across);
	const spot = (k: number): [number, number] => [
		x0 + ((k % across) - 1) * CELL,
		z0 + (Math.floor(k / across) - 1) * CELL,
	];
	for (let k = 0; k < share.length; k++) share[k] = bareness(...spot(k), walled);
	if (!share.some((bare) => bare > 0)) return undefined;
	const places = new Map<number, { at: readonly [number, number, number]; up: number }>();
	const place = (k: number) => {
		const known = places.get(k) ?? skinAt(...spot(k), share[k] as number);
		places.set(k, known);
		return known;
	};
	const [used, bends] = [new Map<number, number>(), new Map<number, [number, number, number]>()];
	const indices: number[] = [];
	for (let row = 0; row < cells + 2; row++)
		for (let column = 0; column < cells + 2; column++) {
			const k = row * across + column;
			const [a, b, c, d] = [k, k + 1, k + across, k + across + 1] as const;
			if (![a, b, c, d].some((corner) => (share[corner] as number) > 0)) continue;
			const inside = row > 0 && column > 0 && row <= cells && column <= cells;
			for (const face of [
				[a, c, b],
				[b, c, d],
			] as const) {
				const [p, q, r] = face.map((corner) => place(corner).at);
				if (!p || !q || !r) continue;
				const [ux, uy, uz] = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
				const [vx, vy, vz] = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
				const turned = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
				for (const corner of face) {
					const bend = bends.get(corner) ?? [0, 0, 0];
					for (const axis of [0, 1, 2] as const) bend[axis] += turned[axis];
					bends.set(corner, bend);
					if (!inside) continue;
					if (!used.has(corner)) used.set(corner, used.size);
					indices.push(used.get(corner) as number);
				}
			}
		}
	if (indices.length === 0) return undefined;
	const [positions, normals, colors] = [[], [], []] as [number[], number[], number[]];
	for (const k of used.keys()) {
		const { at, up } = place(k);
		const bend = bends.get(k) as [number, number, number];
		const length = Math.hypot(...bend) || 1;
		positions.push(...at);
		normals.push(...bend.map((part) => part / length));
		colors.push(share[k] as number, up, 0);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		colors: new Float32Array(colors),
		indices: new Uint32Array(indices),
	};
}

/** Every square of the skin that holds rock. */
export function cliffPatches(walled: Walled): CliffPatch[] {
	const patches: CliffPatch[] = [];
	for (let x = -GROUND / 2; x < GROUND / 2; x += TILE)
		for (let z = -GROUND / 2; z < GROUND / 2; z += TILE) {
			// A square that lies farther from every road than its own half diagonal and the reach has none.
			if (roadEdge(x + TILE / 2, z + TILE / 2) > FROM_ROAD + TILE * 0.71) continue;
			const patch = cliffPatch(x, z, TILE, walled);
			if (patch) patches.push(patch);
		}
	return patches;
}

/** The distance between the places on a cut that may bear a cushion of scrub, in meters. */
const SCRUB_STEP = 1.7;
/** The share of the ledges that bear one, and the part of a bed's height that counts as its ledge. */
const SCRUB_SHARE = 0.4;
const LEDGE = 0.8;

/** The scrub that grows on the ledges, each at the height of the rock under it. */
export function ledgeScrub(walled: Walled): ShrubSpot[] {
	const spots: ShrubSpot[] = [];
	for (let i = -GROUND / 2; i < GROUND / 2; i += SCRUB_STEP)
		for (let j = -GROUND / 2; j < GROUND / 2; j += SCRUB_STEP) {
			const share = (salt: number) => placeShare(i, j, salt);
			if (share(201) > SCRUB_SHARE) continue;
			const [x, z] = [i + SCRUB_STEP * share(202), j + SCRUB_STEP * share(203)];
			const bare = bareness(x, z, walled);
			if (bare < 0.6) continue;
			const { at, up } = skinAt(x, z, bare);
			if (up < LEDGE) continue;
			spots.push({
				x: at[0],
				y: at[1] - 0.05,
				z: at[2],
				scale: 0.2 + 0.35 * share(204),
				wild: true,
			});
		}
	return spots;
}
