// The dry leaves under the island's broad-leaved trees. They lie in heaps against the trunks, in the
// folds of the roots and along the inside of the square's tree beds, and thin out from there.

import { random } from '../../lib/procedural';
import { SQUARE } from './ground';
import { type Build, build, type Color, triangle } from './kit';
import { placeShare } from './objects';
import { drawnGround, OAK, type TreeSpot, treeSpots } from './plan';
import { BED_RADIUS, SQUARE_BEDS, squareSurface } from './town';
import type { FloorSpot } from './weeds';

/** The colors of dead leaves, in linear light: ochre, tan, two browns, and a few still gray-green. */
const LEAF_COLORS: readonly Color[] = [
	[0.25, 0.165, 0.072],
	[0.29, 0.215, 0.125],
	[0.15, 0.094, 0.052],
	[0.205, 0.132, 0.072],
	[0.092, 0.062, 0.042],
	[0.145, 0.148, 0.092],
];
/** The shortest and the longest leaf, in meters. */
const LEAF_LENGTH = [0.05, 0.072] as const;

/** What a patch of leaves holds: its reach in meters, the count, how high they pile, and how much larger each is. */
interface DriftShape {
	readonly reach: number;
	readonly leaves: number;
	readonly pile: number;
	readonly larger: number;
}
export const HEAP_LEAVES: DriftShape = { reach: 0.36, leaves: 150, pile: 0.075, larger: 1 };
export const LOOSE_LEAVES: DriftShape = { reach: 0.9, leaves: 22, pile: 0.006, larger: 1 };

/**
 * A patch of loose leaves. Each is a pointed oval, folded along its middle vein with its tip curled
 * up, and leans its own way on the leaves below it.
 */
export function leafDrift({ reach, leaves, pile, larger }: DriftShape): Build {
	const b = build();
	const next = random(613);
	for (let k = 0; k < leaves; k++) {
		const [way, out] = [next() * Math.PI * 2, next() ** 0.65];
		const [x, z] = [Math.cos(way) * out * reach, Math.sin(way) * out * reach];
		// The patch is highest in its middle, so patches that overlap make one heap.
		const y = 0.012 + pile * (1 - out * out) * next();
		const long = (LEAF_LENGTH[0] + (LEAF_LENGTH[1] - LEAF_LENGTH[0]) * next()) * larger;
		const [turn, lean, roll] = [next() * Math.PI * 2, (next() - 0.4) * 0.9, (next() - 0.5) * 1.1];
		const half = long * (0.2 + 0.09 * next());
		const [fold, curl] = [0.15 + 0.5 * next(), 0.1 + 0.35 * next()];
		const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
		const at = (along: number, side: number, up: number): [number, number, number] => {
			const [a, s] = [along * long, side * half];
			const high = up * half + Math.max(0, a * lean) + Math.abs(s) * fold + s * roll * 0.5;
			return [x + cos * a - sin * s, y + Math.max(0, high), z + sin * a + cos * s];
		};
		const base = LEAF_COLORS[Math.floor(next() * LEAF_COLORS.length)] as Color;
		const tone = 0.75 + 0.5 * next();
		const color: Color = [base[0] * tone, base[1] * tone, base[2] * tone];
		const pale: Color = [color[0] * 1.15, color[1] * 1.15, color[2] * 1.15];
		const [stem, tip] = [at(-0.5, 0, 0), at(0.5, 0, curl * 2)];
		for (const side of [-1, 1]) {
			const [low, high] = [at(-0.2, side * 0.85, 0.05), at(0.17, side, 0.15)];
			const tint = side < 0 ? color : pale;
			triangle(b, stem, low, high, tint);
			triangle(b, stem, high, tip, tint);
		}
	}
	return b;
}

/** The plainer forms of a heap: fewer and larger leaves, each with its error in meters. */
export const HEAP_LEVELS = [
	{ mesh: leafDrift({ ...HEAP_LEAVES, leaves: 70, larger: 1.4 }), error: 0.012 },
	{ mesh: leafDrift({ ...HEAP_LEAVES, leaves: 28, larger: 2.1 }), error: 0.03 },
];

/** How far from a road's edge a tree's heaps are still seen, in meters. */
const SEEN_FROM_ROAD = 2.5;
/** The scale from which an oak is old, with a wide crown that sheds many leaves. */
const OLD = 1.64;
/** How far from a road's edge an old oak's heaps are still seen, in meters. */
const OLD_SEEN = 33;
/** An oak's root flare at a scale of 1, and how far past it the heap thins out, in meters. */
const OAK_FOOT = 0.72;
const HEAP_THINS = 1.7;
/** The patches of a heap at a trunk, and of the loose leaves beyond it. */
const HEAP_PATCHES = 32;
const LOOSE_PATCHES = 12;
/** The size of an olive's leaf beside an oak's. */
const OLIVE_LEAF = 0.82;
/** The patches of a heap that close the ring around the roots. */
const ROOT_PATCHES = 14;
/** How much darker the oaks' leaves are, so that they show on dry grass, for each channel. */
const OAK_SHADE = [0.56, 0.5, 0.45] as const;
/** How far the loose leaves lie from a trunk, in meters. */
const LOOSE_REACH = 5.5;
/** The foot of the old trees in the square's beds, and the inside of the beds' curb, in meters. */
const BED_TRUNK = 0.62;
const BED_INSIDE = BED_RADIUS - 0.5;

type Height = (x: number, z: number) => number;

/** One patch, flat on the ground at its place. */
function patchAt(x: number, z: number, height: Height, key: number): FloorSpot | undefined {
	const step = 0.15;
	const y = height(x, z);
	const slope = [
		(height(x + step, z) - height(x - step, z)) / (2 * step),
		(height(x, z + step) - height(x, z - step)) / (2 * step),
	] as const;
	if (![y, ...slope].every(Number.isFinite) || Math.hypot(...slope) > 1.4) return undefined;
	const tone = 0.85 + 0.3 * placeShare(x, z, 211 + key);
	return {
		x,
		y,
		z,
		turn: placeShare(x, z, 212 + key) * Math.PI * 2,
		scale: 0.85 + 0.35 * placeShare(x, z, 213 + key),
		tint: [tone, tone, tone],
		lean: slope,
	};
}

/** The heaps of dry leaves at the trunks beside the roads, of the oldest oaks and in the square, and the loose ones. */
export function leafHeaps(roadEdge: Height): { thick: FloorSpot[]; loose: FloorSpot[] } {
	const [thick, loose]: [FloorSpot[], FloorSpot[]] = [[], []];
	const lay = (list: FloorSpot[], x: number, z: number, height: Height, key: number): void => {
		const spot = patchAt(x, z, height, key);
		if (spot) list.push(spot);
	};
	const around = (x: number, z: number, foot: number, height: Height, clear: Height): void => {
		const own = (k: number, salt: number) => placeShare(x + k * 0.73, z - k * 0.41, salt);
		for (let k = 0; k < HEAP_PATCHES; k++) {
			// The folds of the roots hold leaves all around. Past them the wind packs the leaves on some
			// sides and sweeps the others bare.
			const atRoots = k < ROOT_PATCHES;
			const way = (atRoots ? k / ROOT_PATCHES + 0.05 * own(k, 201) : own(k, 201)) * Math.PI * 2;
			if (!atRoots && own(Math.floor((way / Math.PI) * 4) + 100, 202) < 0.25) continue;
			const out = foot + (atRoots ? 0.12 * own(k, 203) : HEAP_THINS * own(k, 203) ** 2.4);
			const [px, pz] = [x + Math.cos(way) * out, z + Math.sin(way) * out];
			if (clear(px, pz) > 0.3) lay(thick, px, pz, height, k % 5);
		}
		for (let k = 0; k < LOOSE_PATCHES; k++) {
			const way = k * 2.399963 + own(k, 204);
			const out = foot + LOOSE_REACH * own(k, 205) ** 0.8;
			const [px, pz] = [x + Math.cos(way) * out, z + Math.sin(way) * out];
			if (clear(px, pz) > 0) lay(loose, px, pz, height, k % 5);
		}
	};
	const besideWay = ({ kind, x, z, scale }: TreeSpot): boolean => {
		if (kind !== OAK) return false;
		const edge = roadEdge(x, z);
		return edge > 0 && edge < (scale > OLD ? OLD_SEEN : SEEN_FROM_ROAD);
	};
	const inSquare = (x: number, z: number): boolean =>
		Math.max(Math.abs(x - SQUARE.x) - SQUARE.hx, Math.abs(z - SQUARE.z) - SQUARE.hz) < 0;
	for (const tree of treeSpots())
		if (besideWay(tree) && !inSquare(tree.x, tree.z))
			around(tree.x, tree.z, OAK_FOOT * tree.scale, drawnGround, roadEdge);
	const [heaped, strewn] = [thick.length, loose.length];
	for (const spot of [...thick, ...loose])
		spot.tint = [
			spot.tint[0] * OAK_SHADE[0],
			spot.tint[1] * OAK_SHADE[1],
			spot.tint[2] * OAK_SHADE[2],
		];
	for (const [ox, oz] of SQUARE_BEDS) {
		const [x, z] = [SQUARE.x + ox, SQUARE.z + oz];
		// Inside the curb a leaf that blows in stays, so the bed holds the most along its rim.
		const inBed: Height = (px, pz) => BED_INSIDE - Math.hypot(px - x, pz - z) + 0.31;
		around(x, z, BED_TRUNK, squareSurface, inBed);
		for (let k = 0; k < 60; k++) {
			const way = (k / 60) * Math.PI * 2 + placeShare(x + k, z, 206);
			const packed = placeShare(x + Math.floor((way / Math.PI) * 5), z, 207);
			const out = BED_INSIDE + 0.08 - 0.55 * placeShare(x, z + k, 208) ** 2;
			if (packed > 0.3)
				lay(thick, x + Math.cos(way) * out, z + Math.sin(way) * out, squareSurface, 5);
		}
		for (let k = 0; k < 22; k++) {
			const way = placeShare(x + k, z, 209) * Math.PI * 2;
			const out = BED_RADIUS + 0.25 + 3.4 * placeShare(x, z + k, 210) ** 2;
			lay(
				k % 5 === 0 && out < BED_RADIUS + 0.5 ? thick : loose,
				x + Math.cos(way) * out,
				z + Math.sin(way) * out,
				squareSurface,
				6,
			);
		}
	}
	for (const spot of [...thick.slice(heaped), ...loose.slice(strewn)]) spot.scale *= OLIVE_LEAF;
	return { thick, loose };
}
