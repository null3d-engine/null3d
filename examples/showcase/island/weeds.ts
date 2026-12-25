// What grows and gathers on the town's open ground: tufts of dry grass and grit at the foot of the
// walls and over the paving's edge, and grass, stones and low shrubs on the banks between the houses.
// The places come from the town's plan alone, so every load stands the same ones.
import { Noise, random } from '../../lib/procedural';
import { type Build, build, type Color, HOUSE_KINDS, quad, triangle } from './kit';
import { DOORS, placeShare } from './objects';
import type { YardPlant } from './vines';

/** A place on the ground that takes a small plant or a patch, with its own turn, size and tint. */
export interface FloorSpot {
	x: number;
	y: number;
	z: number;
	turn: number;
	scale: number;
	tint: readonly [number, number, number];
	/** The rise of the ground along x and along z, for a patch that lies flat on a slope. */
	lean?: readonly [number, number];
}

/** A house as the growth at its walls reads it. */
interface WallLot {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/** The distance between two places along a wall, in meters. */
const STEP = 0.36;
/** How far a place's middle lies from the wall, in meters: just clear of its stone base. */
const OUT = 0.14;
/** The length of wall over which the growth comes and goes, in meters. */
const CLUMP = 2.3;
/** The share of the places that carry grit, and the share that grow a tuft where the clumps are thick. */
const GRIT = 0.6;
const TUFTS = 0.75;
/** The share of the places where the wind has heaped leaves, and how far from the wall they reach. */
const LEAVES = 0.5;
const LEAVES_OUT = 0.7;
/** How far to each side of a door the ground is walked bare, in meters. */
const TRODDEN = 0.85;
/** How far below a house's floor its walls reach, in meters. */
const WALL_FOOT = 1.1;

/** Straw first, with some blades that found water and stayed green. */
const TUFT_TINTS = [
	[0.52, 0.42, 0.21],
	[0.46, 0.39, 0.2],
	[0.4, 0.38, 0.17],
	[0.29, 0.34, 0.13],
] as const;
/** Crumbs of plaster, limestone and road dust. */
const GRIT_TINTS = [
	[0.42, 0.33, 0.22],
	[0.46, 0.385, 0.28],
	[0.32, 0.245, 0.155],
] as const;

/** Fallen olive and oak leaves, from fresh brown to gray. */
const LEAF_TINTS = [
	[0.3, 0.2, 0.1],
	[0.36, 0.27, 0.15],
	[0.24, 0.2, 0.13],
	[0.27, 0.27, 0.13],
] as const;
/** Summer flowers gone to seed: straw heads, some still yellow and a few thistles. */
const FLOWER_TINTS = [
	[0.6, 0.47, 0.27],
	[0.66, 0.55, 0.34],
	[0.78, 0.55, 0.12],
	[0.46, 0.32, 0.48],
] as const;

/** One of a list's entries, by a share from 0 to 1. */
const pick = <T>(list: readonly T[], share: number): T =>
	list[Math.min(list.length - 1, Math.floor(share * list.length))] as T;

/**
 * The tufts and the grit along the walls of every house: thick in some stretches and absent in
 * others, clear of the doors, and only where the wall meets ground that nobody drives on.
 */
export function wallFoot(
	lots: readonly WallLot[],
	ground: (x: number, z: number) => number,
	free: (x: number, z: number) => boolean,
): { tufts: FloorSpot[]; grit: FloorSpot[]; leaves: FloorSpot[] } {
	const tufts: FloorSpot[] = [];
	const grit: FloorSpot[] = [];
	const leaves: FloorSpot[] = [];
	for (const lot of lots) {
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const blocks = HOUSE_KINDS[lot.kind]?.blocks ?? [];
		const [door, front] = DOORS[lot.kind] ?? [0, 4];
		blocks.forEach(([x0, z0, x1, z1], own) => {
			const sides = [
				[x0, z1, x1, z1, 0, 1],
				[x1, z1, x1, z0, 1, 0],
				[x1, z0, x0, z0, 0, -1],
				[x0, z0, x0, z1, -1, 0],
			] as const;
			sides.forEach(([ax, az, bx, bz, nx, nz], side) => {
				const long = Math.hypot(bx - ax, bz - az);
				const count = Math.floor(long / STEP);
				for (let k = 0; k < count; k++) {
					const at = (k + 0.5) / count;
					const [wx, wz] = [ax + (bx - ax) * at, az + (bz - az) * at];
					// Another block of the same house stands here, so there is no outer wall.
					const inside = blocks.some(
						([l, b, r, t], other) =>
							other !== own &&
							wx + nx * OUT > l &&
							wx + nx * OUT < r &&
							wz + nz * OUT > b &&
							wz + nz * OUT < t,
					);
					if (inside) continue;
					if (Math.abs(wx - door) < TRODDEN && Math.abs(wz - front) < TRODDEN) continue;
					const thick = placeShare(lot.x + Math.floor((at * long) / CLUMP), lot.z + side, 71);
					const u = wx + nx * OUT;
					const v = wz + nz * OUT;
					const [x, z] = [lot.x + u * cos + v * sin, lot.z - u * sin + v * cos];
					if (!free(x, z)) continue;
					const y = ground(x, z);
					if (y < lot.y - WALL_FOOT) continue;
					const share = (salt: number) => placeShare(x, z, salt);
					const turn = share(72) * Math.PI * 2;
					if (share(73) < GRIT)
						grit.push({
							x,
							y,
							z,
							turn,
							scale: 0.7 + share(74) * 0.6,
							tint: pick(GRIT_TINTS, share(75)),
						});
					const lee = placeShare(lot.x + side, lot.z + Math.floor((at * long) / CLUMP), 79);
					if (share(80) < LEAVES * lee) {
						const out = share(81) * share(81) * LEAVES_OUT;
						const [lx, lz] = [x + (nx * cos + nz * sin) * out, z + (nz * cos - nx * sin) * out];
						leaves.push({
							x: lx,
							y: ground(lx, lz) - 0.008,
							z: lz,
							turn,
							scale: 0.5 + share(82) * 0.4,
							tint: pick(LEAF_TINTS, share(83)),
						});
					}
					if (share(76) < TUFTS * thick * thick)
						tufts.push({
							x,
							y: y - 0.01,
							z,
							turn,
							scale: 0.55 + thick * 0.35 + share(77) * 0.35,
							tint: pick(TUFT_TINTS, share(78)),
						});
				}
			});
		});
	}
	return { tufts, grit, leaves };
}

/** The ground that a town's growth reads: its height, and whether a place on it is open. */
interface OpenGround {
	readonly height: (x: number, z: number) => number;
	readonly free: (x: number, z: number) => boolean;
	/** Whether a place lies close to a wall, where the wind leaves leaves and stones fall. */
	readonly lee?: (x: number, z: number) => boolean;
}

/** Whether a place lies inside one of the houses' walls, or nearer to them than `margin` meters. */
export function insideHouses(
	lots: readonly WallLot[],
	margin: number,
): (x: number, z: number) => boolean {
	const side = 8;
	const listed = new Map<string, WallLot[]>();
	const cell = (value: number) => Math.floor(value / side);
	for (const lot of lots) {
		const reach =
			margin +
			Math.max(
				...(HOUSE_KINDS[lot.kind]?.blocks ?? []).map(([x0, z0, x1, z1]) =>
					Math.hypot(Math.max(-x0, x1), Math.max(-z0, z1)),
				),
			);
		for (let i = cell(lot.x - reach); i <= cell(lot.x + reach); i++)
			for (let j = cell(lot.z - reach); j <= cell(lot.z + reach); j++) {
				const key = `${i},${j}`;
				const list = listed.get(key);
				if (list) list.push(lot);
				else listed.set(key, [lot]);
			}
	}
	return (x, z) =>
		(listed.get(`${cell(x)},${cell(z)}`) ?? []).some((lot) => {
			const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
			const [dx, dz] = [x - lot.x, z - lot.z];
			const [u, v] = [dx * cos - dz * sin, dx * sin + dz * cos];
			return (HOUSE_KINDS[lot.kind]?.blocks ?? []).some(
				([x0, z0, x1, z1]) =>
					u > x0 - margin && u < x1 + margin && v > z0 - margin && v < z1 + margin,
			);
		});
}

/** The distance between two places on a bank, in meters. */
const BANK_STEP = 0.85;
/** The shares of a bank's places near a wall that take fallen leaves and a stone of the wall. */
const LEE_LEAVES = 0.5;
const LEE_STONES = 0.22;
/** The shares of a bank's places that take a stone and a shrub where they gather most. */
const BANK_STONES = 0.3;
const BANK_SHRUBS = 0.028;
/** The rise over run up to which a stone rests on the ground, and the share of the rest that hold on. */
const STONE_REST = 0.25;
const STONES_ON_SLOPE = 0.12;
/** The share of a bank's places that start a group of wild flowers where they gather most. */
const BANK_FLOWERS = 0.045;
/** The least share of a drift that stones and flowers keep anywhere, so no bank lies empty. */
const BANK_LEAST = 0.3;
/** The share of a footpath's fringe that takes a tuft: grass stands thick where feet stop. */
const FRINGE_TUFTS = 0.95;
/** The tufts and fallen leaves around a shrub's foot. */
const SHRUB_FOOT = 7;

const STONE_TINTS = [
	[0.66, 0.65, 0.62],
	[0.8, 0.77, 0.72],
	[0.52, 0.48, 0.42],
] as const;

/** The wild flowers that still bloom in summer: red poppies, white chamomile and violet mallow. */
export type Bloom = 'poppy' | 'chamomile' | 'mallow';

/** A loose group of flowers in bloom: its middle, and how many plants it has. */
export interface Posy {
	readonly x: number;
	readonly z: number;
	readonly count: number;
	readonly bloom: Bloom;
}

/**
 * The growth of the town's banks, inside a circle: dry grass in clumps, stones that gather in
 * drifts, dry flowers, leaves under the walls and a few low shrubs. A footpath, which `worn` tells
 * from 0 to 1, keeps only its grit. `step` is the distance between two places in meters.
 */
export function bankGrowth(
	{ x: cx, z: cz, radius }: { x: number; z: number; radius: number },
	{ height, free, lee }: OpenGround,
	worn: (x: number, z: number) => number,
	step = BANK_STEP,
	/** The middles of groups of flowers that stand wherever the rest grows. */
	posies: readonly Posy[] = [],
): {
	tufts: FloorSpot[];
	grit: FloorSpot[];
	stones: FloorSpot[];
	leaves: FloorSpot[];
	flowers: FloorSpot[];
	/** The plants of the posies, by their kind. */
	blooms: Record<Bloom, FloorSpot[]>;
	shrubs: YardPlant[];
} {
	const next = random(1201);
	/** Finer places hold as many shrubs on the same ground. */
	const shrubby = (step / BANK_STEP) ** 2;
	const noise = new Noise(1203);
	const tufts: FloorSpot[] = [];
	const grit: FloorSpot[] = [];
	const stones: FloorSpot[] = [];
	const leaves: FloorSpot[] = [];
	const flowers: FloorSpot[] = [];
	const shrubs: YardPlant[] = [];
	/** A loose group of one kind of flower: the plants stand closest in its middle, and the outer ones lean out. */
	const group = (
		x: number,
		z: number,
		turn: number,
		count: number,
		tint: Color,
		into: FloorSpot[] = flowers,
	): void => {
		for (let k = 0; k < count; k++) {
			const way = turn + k * 2.399963;
			const share = placeShare(x + k, z, 97);
			const out = 0.16 * Math.sqrt(k) * (0.7 + 0.6 * share);
			const [px, pz] = [x + Math.cos(way) * out, z + Math.sin(way) * out * 0.8];
			if (!free(px, pz) || worn(px, pz) > 0 || Math.hypot(px - cx, pz - cz) > radius) continue;
			const tilt = 0.12 + 0.5 * share * (k / count);
			into.push({
				x: px,
				y: height(px, pz) - 0.012,
				z: pz,
				turn: way * 3,
				scale: 0.6 + 0.6 * placeShare(pz, px, k),
				tint,
				lean: [Math.cos(way) * tilt, Math.sin(way) * tilt],
			});
		}
	};
	/** Grass and leaves gather around a shrub's foot, so it grows out of the bank. */
	const skirt = (x: number, z: number, size: number): void => {
		for (let k = 0; k < SHRUB_FOOT; k++) {
			const way = (k / SHRUB_FOOT + 0.1 * placeShare(x, z, k)) * Math.PI * 2;
			const out = size * (0.45 + 0.6 * placeShare(z, x, k));
			const [px, pz] = [x + Math.cos(way) * out, z + Math.sin(way) * out];
			if (!free(px, pz) || worn(px, pz) > 0 || Math.hypot(px - cx, pz - cz) > radius) continue;
			const spot = { x: px, y: height(px, pz) - 0.012, z: pz, turn: way * 5 };
			tufts.push({
				...spot,
				scale: 0.8 + 0.8 * placeShare(px, pz, 92),
				tint: pick(TUFT_TINTS, placeShare(px, pz, 93)),
			});
			leaves.push({ ...spot, scale: 0.6, tint: pick(LEAF_TINTS, placeShare(px, pz, 94)) });
		}
	};
	const count = Math.ceil(radius / step);
	for (let i = -count; i <= count; i++)
		for (let j = -count; j <= count; j++) {
			const x = cx + (i + next() - 0.5) * step;
			const z = cz + (j + next() - 0.5) * step;
			const [grows, lies, size, tone] = [next(), next(), next(), next()];
			if (Math.hypot(x - cx, z - cz) > radius || !free(x, z)) continue;
			const bare = worn(x, z);
			const clump = Math.min(1, Math.max(0, 0.5 + 1.7 * noise.fbm2(x * 0.32, z * 0.32, 3)));
			const drift = Math.min(1, Math.max(0, 0.4 + 2 * noise.fbm2(x * 0.17 + 80, z * 0.17, 2)));
			const some = BANK_LEAST + (1 - BANK_LEAST) * drift * drift;
			const sheltered = lee?.(x, z) === true;
			const y = height(x, z);
			const turn = tone * 97;
			if (grows < BANK_SHRUBS * shrubby * clump && bare === 0) {
				const scale = 0.35 + size * 0.5;
				shrubs.push({ x, y: y - 0.12, z, scale });
				// Smaller plants crowd the first, so the group has no round outline.
				for (const side of [0, 1, 2]) {
					const way = turn + side * 2.3;
					const [px, pz] = [x + Math.cos(way) * scale * 0.8, z + Math.sin(way) * scale * 0.8];
					if (!free(px, pz) || worn(px, pz) > 0 || Math.hypot(px - cx, pz - cz) > radius) continue;
					const least = 0.4 + 0.3 * placeShare(px, pz, 95);
					shrubs.push({ x: px, y: height(px, pz) - 0.1, z: pz, scale: scale * least });
				}
				skirt(x, z, scale);
			} else if (grows > 1 - BANK_FLOWERS * some * (1 - bare))
				group(x, z, turn, 5 + Math.floor(size * 11), pick(FLOWER_TINTS, (tone * 7) % 1));
			else if (grows < Math.max(0.34 + 0.66 * clump, bare > 0 ? FRINGE_TUFTS : 0) * (1 - bare))
				tufts.push({
					x,
					y: y - 0.015,
					z,
					turn,
					scale: 0.75 + clump * 0.75 + size * 0.5,
					tint: pick(TUFT_TINTS, tone),
				});
			if (sheltered && placeShare(x, z, 96) < LEE_LEAVES)
				leaves.push({
					x,
					y: y - 0.006,
					z,
					turn,
					scale: 0.6 + size * 0.5,
					tint: pick(LEAF_TINTS, tone),
				});
			// Stones roll off a slope, so few of them lie on one.
			const [ahead, across] = [height(x + 0.6, z) - y, height(x, z + 0.6) - y];
			const rests = Math.hypot(ahead, across) < 0.6 * STONE_REST ? 1 : STONES_ON_SLOPE;
			if (lies < (sheltered ? LEE_STONES : BANK_STONES * some) * rests * (1 - 0.7 * bare))
				stones.push({
					x,
					// Most of the stones are small, and a few are as large as a bucket. The soil holds half of
					// each one or more.
					y: y - (0.1 + 0.45 * placeShare(x, z, 99)) * (0.04 + 0.2 * size ** 3),
					z,
					turn,
					scale: 0.04 + 0.2 * size ** 3,
					lean: [ahead / 0.6 + 0.4 * (tone - 0.5), across / 0.6 + 0.4 * (size - 0.5)],
					tint: pick(STONE_TINTS, tone),
				});
			else if (lies > 1 - 0.12 - 0.6 * bare)
				grit.push({ x, y, z, turn, scale: 0.8 + size * 0.7, tint: pick(GRIT_TINTS, tone) });
		}
	const blooms: Record<Bloom, FloorSpot[]> = { poppy: [], chamomile: [], mallow: [] };
	posies.forEach(({ x, z, count, bloom }, k) => {
		group(x, z, k * 1.7, count, [1, 1, 1], blooms[bloom]);
	});
	return { tufts, grit, stones, leaves, flowers, blooms, shrubs };
}

/** The distance between two places along a paving's edge, in meters. */
const EDGE_STEP = 0.2;

/**
 * The growth over the edge of a paved rectangle that meets open ground: tufts lean over the last
 * stones, and grit from the bank lies a little way in. `paved` is the paving's own height.
 */
export function pavingEdge(
	{ x: cx, z: cz, halfX, halfZ }: { x: number; z: number; halfX: number; halfZ: number },
	{ height, free }: OpenGround,
	paved: (x: number, z: number) => number,
): { tufts: FloorSpot[]; grit: FloorSpot[] } {
	const next = random(1301);
	const noise = new Noise(1303);
	const tufts: FloorSpot[] = [];
	const grit: FloorSpot[] = [];
	for (const [nx, nz, out, half] of [
		[0, 1, halfZ, halfX],
		[0, -1, halfZ, halfX],
		[1, 0, halfX, halfZ],
		[-1, 0, halfX, halfZ],
	] as const)
		for (let k = 0; k * EDGE_STEP < half * 2; k++) {
			const along = (k + next()) * EDGE_STEP - half;
			/** The place at a distance out from the paving's edge. */
			const at = (off: number) =>
				[cx + nx * (out + off) + nz * along, cz + nz * (out + off) + nx * along] as const;
			const [grows, lies, off, size, tone] = [next(), next(), next(), next(), next()];
			if (!free(...at(0.4))) continue;
			const thick = Math.min(1, Math.max(0, 0.55 + 1.9 * noise.fbm2(along * 0.45, out + nx, 2)));
			const turn = tone * 97;
			if (grows < 0.25 + 0.7 * thick) {
				const [x, z] = at(-0.24 - 0.2 * thick + off * 0.6);
				tufts.push({
					x,
					y: Math.max(height(x, z), off < 0.7 ? paved(x, z) : -1e3) - 0.012,
					z,
					turn,
					scale: 0.55 + thick * 0.6 + size * 0.4,
					tint: pick(TUFT_TINTS, tone),
				});
			}
			if (lies < 0.12 + 0.3 * thick) {
				const [x, z] = at(-(0.15 + 0.6 * thick) * off * off);
				grit.push({
					x,
					y: paved(x, z),
					z,
					turn,
					scale: 0.7 + size * 0.7,
					tint: pick(GRIT_TINTS, tone),
				});
			}
		}
	return { tufts, grit };
}

/** A color between two, by a share from 0 to 1. */
const mixed = (from: Color, to: Color, share: number): Color => [
	from[0] + (to[0] - from[0]) * share,
	from[1] + (to[1] - from[1]) * share,
	from[2] + (to[2] - from[2]) * share,
];

/** How far the plain forms of a tuft and of a stone lie off, in meters, the stone's for a scale of 1. */
export const TUFT_ERROR = 0.012;
export const STONE_ERROR = 0.05;

/**
 * A tuft of dry grass: blades of many widths that lean out from one root, in loose bunches. Most bend
 * over at their tips, some have a break from which the end hangs down, and a few are only stubs. The
 * plain form has fewer and wider blades of one triangle each.
 */
export function dryTuft(plain = false): Build {
	const b = build();
	const next = random(907);
	const root: Color = [0.76, 0.84, 0.64];
	const tip: Color = [1.25, 1.12, 0.9];
	for (let k = 0; k < (plain ? 16 : 34); k++) {
		const bunch = k % 5;
		const way = bunch * 1.9 + (next() + next() - 1) * (bunch === 0 ? 3 : 0.9);
		const [dx, dz] = [Math.cos(way), Math.sin(way)];
		const lean = 0.2 + next() * 0.9;
		const height = 0.07 + next() * 0.2;
		const slim = next();
		const half = (0.00055 + slim * slim * 0.0015) * (plain ? 2.8 : 1);
		const fate = next();
		const from = next() * 0.05;
		const [px, pz] = [-dz * half, dx * half];
		// The blade rises, bows out, and its tip hangs over.
		const point = (up: number, out: number) =>
			[dx * (from + out * lean * height), up * height, dz * (from + out * lean * height)] as const;
		const broken = !plain && fate < 0.24;
		const stub = !plain && fate > 0.88;
		const bow = 0.12 + 0.3 * slim;
		const rows = plain
			? [point(0, 0)]
			: stub
				? [point(0, 0), point(0.3, 0.12), point(0.42, 0.2)]
				: broken
					? [point(0, 0), point(0.52 + 0.2 * slim, bow), point(0.5 + 0.12 * slim, 0.75)]
					: [point(0, 0), point(0.55, bow), point(0.86, bow + 0.42)];
		for (const [q, low] of rows.entries()) {
			const up = rows[q + 1];
			const [w, v] = [1 - 0.14 * q, 0.86 - 0.14 * q];
			const color = mixed(root, tip, plain ? 0.5 : q / 2);
			if (up)
				quad(
					b,
					[low[0] - px * w, low[1], low[2] - pz * w],
					[low[0] + px * w, low[1], low[2] + pz * w],
					[up[0] + px * v, up[1], up[2] + pz * v],
					[up[0] - px * v, up[1], up[2] - pz * v],
					color,
				);
			else
				triangle(
					b,
					[low[0] - px * w, low[1], low[2] - pz * w],
					[low[0] + px * w, low[1], low[2] + pz * w],
					stub
						? point(0.46, 0.22)
						: broken
							? point(0.2 + 0.2 * next(), 1.15)
							: point(0.92 - 0.2 * next(), 1.25),
					color,
				);
		}
	}
	return b;
}

/** What tells one wild flower's mesh from another's. */
interface FlowerForm {
	/** The petals, how wide each one is as half its angle, and how far they rise to the rim, by their length. */
	readonly petals: number;
	readonly half: number;
	readonly cup: number;
	/** The least length of a petal and how much longer one may be, in meters. */
	readonly size: readonly [number, number];
	readonly color: Color;
	readonly heart: Color;
	/** The heart's size, by a petal's length. */
	readonly knob: number;
	/** One stalk in this many has only seeds. */
	readonly seeds: number;
	readonly stalk: Color;
	/** Whether the petals are broad and round, with a waved rim, and dark at their foot. */
	readonly round?: boolean;
}

/** The part of a flower that a mesh holds: its petals, or its stalks, its hearts and its petals' dark foot. */
export type FlowerPart = 'petals' | 'stalks';
/** The rows of points from a round petal's foot to its rim, by its length, and the points across it. */
const PETAL_ROWS = [0.12, 0.42, 0.74, 1] as const;
const PETAL_ACROSS = 5;
/** How far the plain form of a flower lies off, in meters. */
export const FLOWER_ERROR = 0.005;

/** Flowers gone dry, whose copies' colors tint them. */
const DRY_FLOWER: FlowerForm = {
	petals: 9,
	half: 0.24,
	cup: 0.25,
	size: [0.016, 0.012],
	color: [1, 1, 1],
	heart: [0.52, 0.4, 0.16],
	knob: 0.3,
	seeds: 3,
	stalk: [0.62, 0.68, 0.42],
};

/** The flowers in bloom. */
const BLOOMS: Readonly<Record<Bloom, FlowerForm>> = {
	poppy: {
		petals: 4,
		half: 1.05,
		cup: 0.62,
		size: [0.028, 0.012],
		round: true,
		color: [0.6, 0.03, 0.012],
		heart: [0.025, 0.02, 0.02],
		knob: 0.24,
		seeds: 5,
		stalk: [0.2, 0.26, 0.09],
	},
	chamomile: {
		petals: 13,
		half: 0.17,
		cup: 0.02,
		size: [0.017, 0.007],
		color: [0.82, 0.8, 0.72],
		heart: [0.72, 0.42, 0.03],
		knob: 0.42,
		seeds: 9,
		stalk: [0.22, 0.29, 0.1],
	},
	mallow: {
		petals: 5,
		half: 0.4,
		cup: 0.3,
		size: [0.02, 0.009],
		color: [0.42, 0.13, 0.5],
		heart: [0.6, 0.5, 0.5],
		knob: 0.16,
		seeds: 7,
		stalk: [0.2, 0.28, 0.1],
	},
};

/** A clump of one of the flowers in bloom, or one part of it. The plain form has petals of one face each. */
export const bloom = (kind: Bloom, part?: FlowerPart, plain = false): Build =>
	dryFlower(BLOOMS[kind], part, plain);

/** A clump of wild flowers: thin stalks that lean apart, with open flowers and dry heads of seeds. */
export function dryFlower(form: FlowerForm = DRY_FLOWER, part?: FlowerPart, plain = false): Build {
	const b = build();
	const next = random(919);
	const { petals, stalk, heart } = form;
	for (let k = 0; k < 4; k++) {
		const way = next() * Math.PI * 2;
		const lean = 0.05 + next() * 0.14;
		const tall = 0.2 + next() * 0.24;
		const [x, z] = [Math.cos(way) * lean, Math.sin(way) * lean];
		const [px, pz] = [-Math.sin(way) * 0.0022, Math.cos(way) * 0.0022];
		const foot = 0.15;
		if (part !== 'petals') {
			// The stalk rises, then bows out to its flower.
			const stem = [
				[foot, 0],
				[foot + 0.18, 0.4],
				[foot + 0.52, 0.8],
				[1, 1],
			] as const;
			for (let q = 0; q < stem.length - 1; q++) {
				const [[a, low], [c, high]] = [stem[q], stem[q + 1]] as [
					readonly [number, number],
					readonly [number, number],
				];
				quad(
					b,
					[x * a - px, low * tall, z * a - pz],
					[x * a + px, low * tall, z * a + pz],
					[x * c + px, high * tall, z * c + pz],
					[x * c - px, high * tall, z * c - pz],
					stalk,
				);
			}
		}
		const wide = form.size[0] + next() * form.size[1];
		const tone = 0.85 + next() * 0.35;
		// Each head nods its own way.
		const [nod, side] = [(next() - 0.5) * 1.5, (next() - 0.5) * 1.5];
		const head = (a: number, out: number, up: number) => {
			const [ox, oz] = [Math.cos(a) * out, Math.sin(a) * out];
			return [x + ox - nod * up, tall + up + ox * nod + oz * side, z + oz - side * up] as const;
		};
		const seeded = (k + 1) % form.seeds === 0;
		// A flower has narrow petals with gaps between them. One in three has dropped them and holds a
		// small knob of seeds.
		if (!seeded)
			for (let q = 0; q < petals; q++) {
				const a = way + ((q + 0.3 * next()) / petals) * Math.PI * 2;
				const droop = wide * (form.cup + 0.35 * next());
				const shade = tone * (0.85 + 0.2 * next());
				if (form.round && !plain) {
					const [wave, inner] = [next() * 6, (q % 2) * wide * 0.05];
					/** A point of the petal, by its row's distance out and its place across from -1 to 1. */
					const petal = (out: number, t: number, over = 0) => {
						const reach = wide * out * (1 - 0.24 * t * t * out);
						const lift = droop * out ** 1.5 + inner + over;
						const ruffle = wide * 0.07 * out * out * Math.sin(t * 4.2 + wave);
						return head(a + form.half * t * (0.72 + 0.28 * out), reach, lift + ruffle);
					};
					if (part !== 'stalks') {
						const first = b.positions.length / 3;
						PETAL_ROWS.forEach((out, row) => {
							for (let i = 0; i < PETAL_ACROSS; i++) {
								const t = (i / (PETAL_ACROSS - 1)) * 2 - 1;
								b.positions.push(...petal(out, t));
								const lit = shade * (0.45 + 0.65 * out - 0.1 * t * t);
								b.colors.push(...mixed([0, 0, 0], form.color, lit));
								b.uvs.push(0, 0);
								if (row === 0 || i === 0) continue;
								const at = first + row * PETAL_ACROSS + i;
								const below = at - PETAL_ACROSS;
								b.indices.push(below - 1, at - 1, below, below, at - 1, at);
							}
						});
					}
					if (part !== 'petals') {
						// The dark foot is a fan with a round end.
						const rim = [-0.62, -0.32, 0.1, 0.42, 0.66].map((t) =>
							petal(0.42 - 0.3 * t * t, t, wide * 0.03),
						);
						for (let q = 0; q + 1 < rim.length; q++)
							triangle(
								b,
								petal(0.1, 0, wide * 0.02),
								rim[q + 1] as readonly number[],
								rim[q] as readonly number[],
								heart,
							);
					}
					continue;
				}
				if (part === 'stalks') continue;
				triangle(
					b,
					head(a, wide * 0.2, 0),
					head(a + form.half, wide, droop),
					head(a - form.half, wide, droop),
					mixed([0, 0, 0], form.color, shade),
				);
			}
		if (part === 'petals') continue;
		const knob = wide * (seeded ? 0.42 : form.knob);
		for (let q = 0; q < 4; q++) {
			const [a, c] = [way + (q / 4) * Math.PI * 2, way + ((q + 1) / 4) * Math.PI * 2];
			triangle(b, head(c, knob, 0.001), head(a, knob, 0.001), head(0, 0, knob * 0.9), heart);
			triangle(b, head(a, knob, 0.001), head(c, knob, 0.001), head(0, 0, -knob * 1.4), stalk);
		}
	}
	return b;
}

/** How far the plain form of the grit lies off, in meters. */
export const GRIT_ERROR = 0.006;

/**
 * A patch of grit: small worn stones, a few of them large enough to throw a shade. The plain form
 * draws each one as a low point.
 */
export function gritPatch(plain = false): Build {
	const b = build();
	const next = random(911);
	for (let k = 0; k < 12; k++) {
		const way = next() * Math.PI * 2;
		const out = Math.sqrt(next()) * 0.22;
		const [x, z] = [Math.cos(way) * out, Math.sin(way) * out * 0.7];
		const size = 0.006 + next() * next() * 0.022;
		const turn = next() * Math.PI * 2;
		const tone = 0.6 + next() * 0.4;
		const color: Color = [tone, tone, tone];
		const foot: Color = [tone * 0.7, tone * 0.68, tone * 0.64];
		const sides = plain ? 4 : 5;
		const [lean, bank] = [size * 0.2 * Math.cos(turn), size * 0.2 * Math.sin(turn)];
		// Most of a pebble lies in the soil, so it shows as a low, flat back.
		const high = size * (0.3 + 0.12 * Math.sin(k * 1.7));
		const at = (q: number, out: number, up: number) => {
			const a = turn + (q / sides) * Math.PI * 2;
			const r = size * out * (0.85 + 0.25 * Math.sin((q % sides) * 2.3 + k));
			return [x + Math.cos(a) * r + lean * up, high * up, z + Math.sin(a) * r + bank * up] as const;
		};
		const top = [x + lean, high, z + bank] as const;
		for (let q = 0; q < sides; q++) {
			if (plain) {
				triangle(b, at(q + 1, 1, 0), at(q, 1, 0), top, color);
				continue;
			}
			// Steep sides under a low, worn crown, whose rim is not level.
			const rim = (n: number) => at(n, 0.72, 0.7 + 0.14 * Math.sin((n % sides) * 1.9 + k));
			quad(b, at(q + 1, 1, 0), at(q, 1, 0), rim(q), rim(q + 1), foot);
			triangle(b, rim(q + 1), rim(q), top, color);
		}
	}
	return b;
}

/** The flat faces of a loose stone, and the points of its skin around it and from foot to top. */
const STONE_FACES = 11;
const STONE_AROUND = 26;
const STONE_UP = 15;

/**
 * A loose limestone, about two meters across before its scale: broken faces that meet in worn edges,
 * with soil on its foot and specks of lichen. Its skin shares its vertices, so the edges stay soft.
 */
export function fieldStone(plain = false): Build {
	const b = build();
	const [around, high] = plain ? [10, 6] : [STONE_AROUND, STONE_UP];
	const next = random(5231);
	const noise = new Noise(77);
	const faces = Array.from({ length: STONE_FACES }, (_, k) => {
		const y = 1 - (2 * (k + 0.5)) / STONE_FACES;
		const turn = k * 2.4 + next() * 0.8;
		const flat = Math.sqrt(1 - y * y);
		return [Math.cos(turn) * flat, y, Math.sin(turn) * flat, 0.62 + next() * 0.3] as const;
	});
	for (let row = 0; row <= high; row++)
		for (let k = 0; k <= around; k++) {
			const down = (row / high) * Math.PI;
			const turn = ((k % around) / around) * Math.PI * 2;
			const [x, y, z] = [
				Math.sin(down) * Math.cos(turn),
				-Math.cos(down),
				Math.sin(down) * Math.sin(turn),
			];
			// The nearest faces cut the skin, and a soft least of them rounds the edges between them.
			let near = 0;
			for (const [fx, fy, fz, far] of faces)
				near += Math.max(0, (x * fx + y * fy + z * fz) / far) ** 44;
			const out = near ** (-1 / 44) * (1 + 0.09 * noise.fbm2(x * 2.6 + 9, z * 2.6 + y * 4, 3));
			b.positions.push(x * out * 1.1, y * out * 0.8, z * out * 0.9);
			// Dirt climbs the foot in a ragged line, and lichen grows in gray and ochre patches on what
			// faces the sky.
			const ragged = 0.3 * noise.fbm2(x * 4 + 3, z * 4 + y, 2);
			const soil = Math.min(1, Math.max(0, 0.75 - y * 2.4 + ragged));
			const speck = noise.fbm2(x * 7 + y * 5 + 31, z * 7 - y * 4, 3);
			const tone = 0.42 * (1 + 0.42 * speck);
			const patch = noise.fbm2(x * 3.1 + 57, z * 3.1 + y * 3.7, 3) + 0.18 * y;
			const lichen = Math.min(1, Math.max(0, (patch - 0.14) * 7));
			const ochre = noise.value2(x * 2.3 + 11, z * 2.3) > 0.35 ? 1 : 0;
			const bare: Color = [tone, tone * 0.9, tone * 0.75];
			const grown = mixed(bare, ochre ? [0.36, 0.27, 0.1] : [0.44, 0.44, 0.36], 0.75 * lichen);
			b.colors.push(...mixed(grown, [0.2, 0.145, 0.085], 0.85 * soil));
			b.uvs.push(0, 0);
		}
	const across = around + 1;
	for (let row = 0; row < high; row++)
		for (let k = 0; k < around; k++) {
			const at = row * across + k;
			const up = at + across;
			b.indices.push(at, up, at + 1, at + 1, up, up + 1);
		}
	return b;
}
