// The kitchen gardens of the town's houses: a plot of tilled soil behind or beside a house, with a
// low dry stone wall on the sides that face away from it, a trodden path in from the front door, and
// rows of vegetables, herbs and young vines. The places come from the houses and the ground alone, so
// every load stands the same ones.
import { CROP_KINDS, CROP_STEP } from './crops';
import { type Build, HOUSE_KINDS } from './kit';
import { DOORS, placeShare } from './objects';
import type { RowPlant } from './plots';

/** A house as its garden reads it. */
export interface GardenLot {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/** The ground that the gardens lie on: its height, and whether a place on it may be dug. */
export interface GardenGround {
	readonly height: (x: number, z: number) => number;
	readonly free: (x: number, z: number) => boolean;
}

/** A point on the ground. */
export type Place = readonly [x: number, z: number];

/** One house's garden, whose corners run round it from the house's near side. */
export interface Garden {
	/** A place of the garden, from 0 to 1 along the house's wall and from 0 to 1 away from it. */
	readonly at: (along: number, out: number) => Place;
	/** Its length along the house's wall and its depth away from it, in meters. */
	readonly long: number;
	readonly deep: number;
	/** The way from the front door round the house to the garden's gate. */
	readonly path: readonly Place[];
	/** The garden's own number from 0 to 1. */
	readonly share: number;
}

/** The share of the houses that keep a garden where the ground gives them room. */
const KEPT = 0.92;
/** The room between a house's wall and its garden, in meters, where people walk round. */
const WALK = 1.3;
/** The least and the most depth of a garden, its longest side and its shortest, in meters. */
const LEAST_DEEP = 2.8;
const MOST_DEEP = 10;
const LONGEST = 15;
const SHORTEST = 3.2;
/** The distance between two places that a garden's ground is read at, in meters. */
const READ = 0.9;
/** The open ground that a garden keeps round it, in meters. */
const MARGIN = 0.5;
/** The most that the ground may rise from one read place to the next, in meters. */
const STEEPEST = 0.62;

/** The bounds of a house's walls in its own frame: the least and the most across and forward. */
function bounds(kind: number): [x0: number, z0: number, x1: number, z1: number] {
	const all: [number, number, number, number] = [0, 0, 0, 0];
	for (const [x0, z0, x1, z1] of HOUSE_KINDS[kind]?.blocks ?? []) {
		all[0] = Math.min(all[0], x0);
		all[1] = Math.min(all[1], z0);
		all[2] = Math.max(all[2], x1);
		all[3] = Math.max(all[3], z1);
	}
	return all;
}

/** Whether all the ground of a rectangle is open and gentle, by the corner, the sides and their lengths. */
function open(
	ground: GardenGround,
	taken: (x: number, z: number) => boolean,
	at: (u: number, v: number) => Place,
	[u0, v0, u1, v1]: readonly [number, number, number, number],
): boolean {
	const [across, forward] = [Math.ceil((u1 - u0) / READ), Math.ceil((v1 - v0) / READ)];
	let before: number[] = [];
	for (let k = 0; k <= forward; k++) {
		const row: number[] = [];
		for (let i = 0; i <= across; i++) {
			const [x, z] = at(u0 + ((u1 - u0) * i) / across, v0 + ((v1 - v0) * k) / forward);
			if (!ground.free(x, z) || taken(x, z)) return false;
			const y = ground.height(x, z);
			if (i > 0 && Math.abs(y - (row[i - 1] as number)) > STEEPEST) return false;
			if (k > 0 && Math.abs(y - (before[i] as number)) > STEEPEST) return false;
			row.push(y);
		}
		before = row;
	}
	return true;
}

/**
 * Finds each house's garden: the largest open rectangle behind it or beside it, clear of the roads,
 * the other houses and the gardens before it. A house with no room has none.
 */
export function houseGardens(lots: readonly GardenLot[], ground: GardenGround): Garden[] {
	const gardens: Garden[] = [];
	const claimed = new Set<string>();
	const key = (x: number, z: number) => `${Math.floor(x)},${Math.floor(z)}`;
	const taken = (x: number, z: number) => claimed.has(key(x, z));
	for (const lot of lots) {
		const share = placeShare(lot.x, lot.z, 131);
		if (share > KEPT) continue;
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const at = (u: number, v: number): Place => [
			lot.x + u * cos + v * sin,
			lot.z - u * sin + v * cos,
		];
		const [x0, z0, x1, z1] = bounds(lot.kind);
		const [across, forward] = DOORS[lot.kind] ?? [0, z1];
		let best: { area: number; make: () => Garden; claim: () => void } | undefined;
		// Behind the house, then to its two sides. A side's garden starts behind the front wall.
		for (const [side, wall, from, to] of [
			['back', z0 - WALK, x0 - 1, x1 + 1],
			['right', x1 + WALK, z0 - 1, z1 - 1],
			['left', x0 - WALK, z0 - 1, z1 - 1],
		] as const) {
			const turn = side === 'back' || side === 'left' ? -1 : 1;
			const rect = (a: number, c: number, deep: number) =>
				(side === 'back'
					? [a, wall - deep, c, wall]
					: side === 'right'
						? [wall, a, wall + deep, c]
						: [wall - deep, a, wall, c]) as [number, number, number, number];
			// The garden may give up a part at either end of the wall to a road or a neighbor.
			for (const [cutA, cutB] of [
				[0, 0],
				[0, 0.3],
				[0.3, 0],
				[0.3, 0.3],
				[0, 0.55],
				[0.55, 0],
			] as const) {
				const whole = Math.min(LONGEST, to - from);
				const [a, c] = [from + whole * cutA, from + whole * (1 - cutB)];
				const long = c - a;
				if (long < SHORTEST) continue;
				for (let deep = MOST_DEEP; deep >= LEAST_DEEP; deep -= 0.8) {
					if (best && long * deep <= best.area) break;
					const [u0, v0, u1, v1] = rect(a, c, deep);
					if (!open(ground, taken, at, [u0 - MARGIN, v0 - MARGIN, u1 + MARGIN, v1 + MARGIN]))
						continue;
					const place = (along: number, out: number): Place =>
						side === 'back'
							? at(a + long * along, wall + turn * deep * out)
							: at(wall + turn * deep * out, a + long * along);
					best = {
						area: long * deep,
						claim: () => {
							for (let u = u0 - MARGIN; u <= u1 + MARGIN; u += 0.5)
								for (let v = v0 - MARGIN; v <= v1 + MARGIN; v += 0.5) claimed.add(key(...at(u, v)));
						},
						make: () => {
							// The path leaves the door, turns the corner on the garden's own side, and enters it.
							const corner =
								side === 'left' ||
								(side === 'back' && Math.abs(across - x0) < Math.abs(x1 - across))
									? x0 - WALK * 0.55
									: x1 + WALK * 0.55;
							const gate = place(side === 'back' ? (corner < 0 ? 0.12 : 0.88) : 0.7, 0.04);
							const path: Place[] = [at(across, forward + 0.9), at(corner, z1 + 0.8)];
							if (side === 'back') path.push(at(corner, z0 - WALK * 0.5));
							path.push(gate);
							return { at: place, long, deep, path, share };
						},
					};
					break;
				}
			}
		}
		if (!best) continue;
		best.claim();
		gardens.push(best.make());
	}
	return gardens;
}

/** Whether a place lies in one of the gardens. */
export function inGardens(gardens: readonly Garden[]): (x: number, z: number) => boolean {
	const cells = new Set<string>();
	for (const garden of gardens)
		for (let a = 0; a <= garden.long; a += 0.35)
			for (let o = 0; o <= garden.deep; o += 0.35) {
				const [x, z] = garden.at(a / garden.long, o / garden.deep);
				cells.add(`${Math.round(x * 2)},${Math.round(z * 2)}`);
			}
	return (x, z) => cells.has(`${Math.round(x * 2)},${Math.round(z * 2)}`);
}

/** The distance between two rows of a garden, in meters. */
const ROWS = 0.95;
/** The soil between the walls and the first row that stays unplanted, in meters. */
const BORDER = 0.75;
/** How high the soil is drawn up along a row, over the furrows beside it, in meters. */
const RIDGE = 0.13;

/** How many rows a garden's depth holds. */
const rowsIn = (deep: number): number => Math.max(1, Math.floor((deep - 2 * BORDER) / ROWS) + 1);

/** The plants of every garden, in rows along the house's wall, with a gap where one has failed. */
export function gardenPlants(
	gardens: readonly Garden[],
	height: (x: number, z: number) => number,
): RowPlant[] {
	const plants: RowPlant[] = [];
	for (const garden of gardens) {
		const { long, deep, at, share } = garden;
		for (let r = 0; r < rowsIn(deep); r++) {
			// Each crop takes a pair of rows, and a row's plants are of one age.
			const pick = placeShare(share * 997, r >> 1, 132);
			const crop = CROP_KINDS[Math.floor(pick * CROP_KINDS.length)] ?? 'herb';
			const age = 0.8 + 0.35 * placeShare(share * 997, r, 133);
			const each = Math.max(2, Math.floor((long - 2 * BORDER) / CROP_STEP[crop]));
			const out = Math.min((BORDER + r * ROWS) / deep, 1 - BORDER / deep);
			for (let k = 0; k <= each; k++) {
				const [x, z] = at((BORDER + ((long - 2 * BORDER) * k) / each) / long, out);
				const [own, tone] = [placeShare(x, z, 134), placeShare(x, z, 135)];
				if (own < 0.08) continue;
				const shade = 0.82 + 0.36 * tone;
				plants.push({
					x,
					y: height(x, z) + SOIL_LIFT + RIDGE * 0.8,
					z,
					turn: own * Math.PI * 2,
					scale: (0.85 + 0.3 * own) * age,
					tint: [shade * (0.95 + 0.15 * own), shade, shade * 0.95],
					crop,
				});
			}
		}
	}
	return plants;
}

/** The length of a stretch of the tilled soil along a row, in meters. */
const CELL = 1;
/** How far the furrows lie over the ground, in meters. */
const SOIL_LIFT = 0.05;
/** The linear colors of damp tilled soil and of the earth that has dried. */
const DAMP = [0.15, 0.1, 0.06] as const;
const DRY = [0.27, 0.2, 0.125] as const;

/**
 * Adds the gardens' tilled soil to a mesh, as sheets that follow the ground and rise into a ridge under
 * each row of plants. The first texture coordinate is the way in from a sheet's edge, so the
 * surface's shader can tear that edge.
 */
export function addGardenSoil(
	b: Build,
	gardens: readonly Garden[],
	height: (x: number, z: number) => number,
): void {
	for (const { at, long, deep, share } of gardens) {
		// One line runs down each furrow and one along the top of each ridge, between the two edges.
		const lines = [0];
		for (let k = 0; k <= 2 * rowsIn(deep); k++) {
			const line = BORDER + ((k - 1) * ROWS) / 2;
			if (line < deep - 0.15) lines.push(line);
		}
		lines.push(deep);
		const across = Math.ceil(long / CELL);
		const first = b.positions.length / 3;
		// The corners' order decides which way a face looks, and a garden on the left runs the other way.
		const [[ox, oz], [ax, az], [bx, bz]] = [at(0, 0), at(1, 0), at(0, 1)];
		const up = (bz - oz) * (ax - ox) - (bx - ox) * (az - oz) < 0;
		lines.forEach((line, k) => {
			const top = k > 0 && k < lines.length - 1 && k % 2 === 0;
			for (let i = 0; i <= across; i++) {
				const [x, z] = at(i / across, line / deep);
				const end = Math.min(i / across, 1 - i / across) * long;
				const inside = Math.min(end, line, deep - line);
				const own = placeShare(x, z, 136);
				const ridge = top ? RIDGE * (0.8 + 0.4 * own) * Math.min(1, end / BORDER) : 0;
				const dry = (top ? 0.45 : 0) + 0.35 * own + 0.2 * share;
				b.positions.push(x, height(x, z) + SOIL_LIFT + ridge, z);
				b.colors.push(...DAMP.map((damp, c) => damp + ((DRY[c] as number) - damp) * dry));
				b.uvs.push(inside, 0);
				if (i === across || k === lines.length - 1) continue;
				const p = first + k * (across + 1) + i;
				const q = p + across + 1;
				if (up) b.indices.push(p, p + 1, q, p + 1, q + 1, q);
				else b.indices.push(p, q, p + 1, p + 1, q, q + 1);
			}
		});
	}
}

/** The lines of a garden's low wall: down both sides from the house and along the far end. */
export function gardenWalls(garden: Garden, step: number): Place[] {
	const { at, long, deep } = garden;
	const line: Place[] = [];
	const [down, along] = [
		Math.max(1, Math.round(deep / step)),
		Math.max(1, Math.round(long / step)),
	];
	for (let k = 0; k <= down; k++) line.push(at(0, k / down));
	for (let k = 1; k <= along; k++) line.push(at(k / along, 1));
	for (let k = down - 1; k >= 0; k--) line.push(at(1, k / down));
	return line;
}
