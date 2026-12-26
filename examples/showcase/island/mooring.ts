// What ties the harbour's boats to its stone: iron bollards on the quay's edge, mooring rings under
// it, and ropes from each boat's stern that hang in a curve between the two.
import type { Build, Color } from './kit';
import { turned } from './kit';

/** A boat that lies stern to the stone: its place, its heading and its size. */
export interface MooredBoat {
	readonly x: number;
	readonly z: number;
	readonly yaw: number;
	readonly size: number;
}

/** How far a boat's stern lies behind its middle, half its stern's width and its cleats' height, in meters. */
const STERN = 4.4;
const CLEATS = 1.05;
const CLEAT_HEIGHT = 1.02;
/** The longest way from a stern to the stone that a rope still spans, in meters. */
const ROPE_REACH = 7;
/** How far in from the stone's edge a bollard stands, in meters. */
const BOLLARD_IN = 0.45;
/** A rope's radius, its sag for each meter of its span, its parts along and its sides. */
export const ROPE_RADIUS = 0.016;
const ROPE_SAG = 0.11;
const ROPE_PARTS = 10;
const ROPE_SIDES = 5;
const IRON: Color = [0.045, 0.036, 0.03];
const RUST: Color = [0.16, 0.075, 0.035];

/** A bollard's outline: a flared foot, a waist and a mushroom head. */
const BOLLARD = [
	[0.17, 0],
	[0.17, 0.05],
	[0.11, 0.1],
	[0.095, 0.3],
	[0.15, 0.36],
	[0.165, 0.42],
	[0.13, 0.48],
	[0, 0.5],
] as const;

type Point = readonly [number, number, number];

/** A round line through points, for a rope or an iron ring. */
export function tube(
	b: Build,
	line: readonly Point[],
	radius: number,
	sides: number,
	color: Color,
): void {
	const first = b.positions.length / 3;
	line.forEach((p, k) => {
		const a = line[Math.max(0, k - 1)] as Point;
		const c = line[Math.min(line.length - 1, k + 1)] as Point;
		const way = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
		const long = Math.hypot(...way) || 1;
		const [tx, ty, tz] = [way[0] / long, way[1] / long, way[2] / long];
		// One side lies level across the line, and the other stands on both.
		const flat = Math.hypot(tx, tz);
		const [sx, sz] = flat > 1e-3 ? [-tz / flat, tx / flat] : [1, 0];
		const [ux, uy, uz] = [-ty * sz, tz * sx - tx * sz, ty * sx];
		for (let side = 0; side <= sides; side++) {
			const angle = (side / sides) * Math.PI * 2;
			const [c1, s1] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
			b.positions.push(p[0] + sx * c1 - ux * s1, p[1] - uy * s1, p[2] + sz * c1 - uz * s1);
			b.colors.push(...color);
			b.uvs.push(0, 0);
		}
		if (k + 1 === line.length) return;
		for (let side = 0; side < sides; side++) {
			const at = first + k * (sides + 1) + side;
			b.indices.push(at, at + sides + 1, at + 1, at + 1, at + sides + 1, at + sides + 2);
		}
	});
}

/** The way that a rope takes between two points, as a hanging curve. */
export function hanging(from: Point, to: Point): Point[] {
	const span = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
	return Array.from({ length: ROPE_PARTS + 1 }, (_, k) => {
		const t = k / ROPE_PARTS;
		const sag = 4 * t * (1 - t) * span * ROPE_SAG;
		return [
			from[0] + (to[0] - from[0]) * t,
			from[1] + (to[1] - from[1]) * t - sag,
			from[2] + (to[2] - from[2]) * t,
		] as const;
	});
}

/** An iron ring that hangs flat against a wall that faces the way `[nx, nz]`. */
function ring(b: Build, x: number, y: number, z: number, nx: number, nz: number): void {
	const line: Point[] = [];
	for (let k = 0; k <= 12; k++) {
		const angle = (k / 12) * Math.PI * 2;
		const across = Math.cos(angle) * 0.09;
		line.push([
			x - nz * across + nx * 0.03,
			y + Math.sin(angle) * 0.09,
			z + nx * across + nz * 0.03,
		]);
	}
	tube(b, line, 0.012, ROPE_SIDES, RUST);
}

/**
 * The ties of every boat whose stern lies near stone: the iron, and the ropes. `stone` gives the
 * height of the quay or the mole at a place, and nothing over water. Returns how many boats it tied.
 */
export function tieBoats(
	b: Build,
	ropes: Build,
	boats: readonly MooredBoat[],
	stone: (x: number, z: number) => number | undefined,
): number {
	let tied = 0;
	for (const { x, z, yaw, size } of boats) {
		const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
		const stern = STERN * size;
		const [sx, sz] = [x - fx * stern, z - fz * stern];
		let edge = 0;
		while (edge < ROPE_REACH && stone(sx - fx * edge, sz - fz * edge) === undefined) edge += 0.1;
		const height = stone(sx - fx * edge, sz - fz * edge);
		if (height === undefined || edge < 0.3) continue;
		tied++;
		for (const side of [-1, 1]) {
			const [ax, az] = [fz * side, -fx * side];
			const cleat = [
				sx + ax * CLEATS * size,
				CLEAT_HEIGHT * size,
				sz + az * CLEATS * size,
			] as const;
			// The two ropes cross a little outward, to a bollard each.
			const out = CLEATS * size + 0.7;
			const back = edge + BOLLARD_IN;
			const [px, pz] = [sx - fx * back + ax * out, sz - fz * back + az * out];
			const top = stone(px, pz);
			if (top === undefined) continue;
			turned(
				b,
				px,
				pz,
				BOLLARD.map(([radius, up]) => [radius, top + up] as const),
				12,
				IRON,
			);
			tube(ropes, hanging(cleat, [px, top + 0.3, pz]), ROPE_RADIUS, ROPE_SIDES, [1, 1, 1]);
			// Two turns lie around the bollard's waist.
			const turns: Point[] = [];
			for (let k = 0; k <= 20; k++) {
				const angle = (k / 10) * Math.PI * 2;
				turns.push([
					px + Math.cos(angle) * 0.112,
					top + 0.24 + k * 0.0035,
					pz + Math.sin(angle) * 0.112,
				]);
			}
			tube(ropes, turns, ROPE_RADIUS, ROPE_SIDES, [1, 1, 1]);
		}
		ring(b, sx - fx * (edge - 0.02), height - 0.75, sz - fz * (edge - 0.02), fx, fz);
	}
	return tied;
}
