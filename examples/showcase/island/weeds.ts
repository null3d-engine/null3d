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
	[0.42, 0.36, 0.27],
	[0.52, 0.47, 0.38],
	[0.33, 0.27, 0.19],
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
): { tufts: FloorSpot[]; grit: FloorSpot[] } {
	const tufts: FloorSpot[] = [];
	const grit: FloorSpot[] = [];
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
	return { tufts, grit };
}

/** The ground that a town's growth reads: its height, and whether a place on it is open. */
interface OpenGround {
	readonly height: (x: number, z: number) => number;
	readonly free: (x: number, z: number) => boolean;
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
/** The shares of a bank's places that take a stone and a shrub where they gather most. */
const BANK_STONES = 0.16;
const BANK_SHRUBS = 0.028;

const STONE_TINTS = [
	[0.55, 0.5, 0.41],
	[0.62, 0.58, 0.49],
	[0.46, 0.4, 0.31],
] as const;

/**
 * The growth of the town's banks, inside a circle: dry grass in clumps, stones that gather in
 * drifts, and a few low shrubs. A footpath, which `worn` tells from 0 to 1, keeps only its grit.
 */
export function bankGrowth(
	{ x: cx, z: cz, radius }: { x: number; z: number; radius: number },
	{ height, free }: OpenGround,
	worn: (x: number, z: number) => number,
): { tufts: FloorSpot[]; grit: FloorSpot[]; stones: FloorSpot[]; shrubs: YardPlant[] } {
	const next = random(1201);
	const noise = new Noise(1203);
	const tufts: FloorSpot[] = [];
	const grit: FloorSpot[] = [];
	const stones: FloorSpot[] = [];
	const shrubs: YardPlant[] = [];
	const count = Math.ceil(radius / BANK_STEP);
	for (let i = -count; i <= count; i++)
		for (let j = -count; j <= count; j++) {
			const x = cx + (i + next() - 0.5) * BANK_STEP;
			const z = cz + (j + next() - 0.5) * BANK_STEP;
			const [grows, lies, size, tone] = [next(), next(), next(), next()];
			if (Math.hypot(x - cx, z - cz) > radius || !free(x, z)) continue;
			const bare = worn(x, z);
			const clump = Math.min(1, Math.max(0, 0.5 + 1.7 * noise.fbm2(x * 0.32, z * 0.32, 3)));
			const drift = Math.min(1, Math.max(0, 0.4 + 2 * noise.fbm2(x * 0.17 + 80, z * 0.17, 2)));
			const y = height(x, z);
			const turn = tone * 97;
			if (grows < BANK_SHRUBS * clump && bare === 0)
				shrubs.push({ x, y: y - 0.05, z, scale: 0.35 + size * 0.5 });
			else if (grows < (0.18 + 0.82 * clump) * (1 - bare))
				tufts.push({
					x,
					y: y - 0.015,
					z,
					turn,
					scale: 0.75 + clump * 0.75 + size * 0.5,
					tint: pick(TUFT_TINTS, tone),
				});
			if (lies < BANK_STONES * drift * (1 - 0.7 * bare))
				stones.push({
					x: x + 0.3,
					// Most of the stones are small, and a few are as large as a bucket. Each lies half in the soil.
					y: y - 0.02 - 0.08 * size ** 4,
					z,
					turn,
					scale: 0.035 + 0.24 * size ** 4,
					tint: pick(STONE_TINTS, tone),
				});
			else if (lies > 1 - 0.12 - 0.6 * bare)
				grit.push({ x, y, z, turn, scale: 0.8 + size * 0.7, tint: pick(GRIT_TINTS, tone) });
		}
	return { tufts, grit, stones, shrubs };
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
				const [x, z] = at(-0.06 - 0.22 * thick + off * 0.6);
				tufts.push({
					x,
					y: Math.max(height(x, z), off < 0.4 ? paved(x, z) : -1e3) - 0.012,
					z,
					turn,
					scale: 0.55 + thick * 0.6 + size * 0.4,
					tint: pick(TUFT_TINTS, tone),
				});
			}
			if (lies < 0.3 + 0.65 * thick) {
				const [x, z] = at(-(0.1 + 0.75 * thick) * off);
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

/** A tuft of dry grass: thin blades that lean out from one root and bend over at their tips. */
export function dryTuft(): Build {
	const b = build();
	const next = random(907);
	const root: Color = [0.72, 0.86, 0.62];
	const tip: Color = [1.12, 1, 0.8];
	for (let k = 0; k < 18; k++) {
		const way = next() * Math.PI * 2;
		const [dx, dz] = [Math.cos(way), Math.sin(way)];
		const lean = 0.15 + next() * 0.75;
		const height = 0.09 + next() * 0.2;
		const half = 0.0025 + next() * 0.002;
		const from = next() * 0.045;
		const [px, pz] = [-dz * half, dx * half];
		const point = (up: number, out: number) =>
			[dx * (from + out * lean * height), up * height, dz * (from + out * lean * height)] as const;
		const [low, bend, end] = [point(0, 0), point(0.62, 0.42), point(1, 1.05)];
		quad(
			b,
			[low[0] - px, low[1], low[2] - pz],
			[low[0] + px, low[1], low[2] + pz],
			[bend[0] + px * 0.8, bend[1], bend[2] + pz * 0.8],
			[bend[0] - px * 0.8, bend[1], bend[2] - pz * 0.8],
			root,
		);
		triangle(
			b,
			[bend[0] - px * 0.8, bend[1], bend[2] - pz * 0.8],
			[bend[0] + px * 0.8, bend[1], bend[2] + pz * 0.8],
			end,
			tip,
		);
	}
	return b;
}

/** A patch of grit: small broken stones, a few of them large enough to throw a shade. */
export function gritPatch(): Build {
	const b = build();
	const next = random(911);
	for (let k = 0; k < 16; k++) {
		const way = next() * Math.PI * 2;
		const out = Math.sqrt(next()) * 0.2;
		const [x, z] = [Math.cos(way) * out, Math.sin(way) * out * 0.7];
		const size = 0.006 + next() * next() * 0.022;
		const turn = next() * Math.PI * 2;
		const tone = 0.75 + next() * 0.5;
		const color: Color = [tone, tone, tone];
		// Four slanted faces under an off-middle point make a stone that shows three sides at most.
		const corner = (q: number) => {
			const a = turn + (q / 4) * Math.PI * 2;
			const r = size * (0.8 + 0.35 * Math.sin(q * 2.3 + k));
			return [x + Math.cos(a) * r, 0, z + Math.sin(a) * r] as const;
		};
		const top = [x + size * 0.25 * Math.cos(turn), size * 0.85, z + size * 0.25 * Math.sin(turn)];
		for (let q = 0; q < 4; q++) triangle(b, corner(q + 1), corner(q), top, color);
	}
	return b;
}
