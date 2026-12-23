// The dirt that gathers in an old town: dark earth along the foot of its walls, and trodden patches
// beside its roads and before its doors. Each piece is a thin sheet that follows the ground, whose
// first texture coordinate is the way in from its edge, so the surface's shader can tear that edge.
import { type Build, build, HOUSE_KINDS } from './kit';
import { DOORS, placeShare } from './objects';

/** A house whose walls gather dirt. */
export interface DirtLot {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly kind: number;
}

/** The ground that the dirt lies on: its height, and whether a place on it is open earth. */
export interface DirtGround {
	readonly height: (x: number, z: number) => number;
	readonly free: (x: number, z: number) => boolean;
}

/** How far a wall's dirt reaches out, and the step along the wall, in meters. */
const WALL_REACH = 0.75;
const WALL_STEP = 0.6;
/** Where the strip reads the ground at the wall's foot, and where it bends, in meters from the wall. */
const WALL_NEAR = 0.08;
const WALL_MIDDLE = 0.35;
/** How far the ground may fall below a house's floor before its wall stands on a plinth, in meters. */
const WALL_FOOT = 0.7;
/** How far the sheets lie over the ground, and how far one may lie over the next, in meters. */
const LIFT = 0.012;
const LIFT_SPREAD = 0.014;
/** The dirt's tones as linear colors: damp soil, dry earth and gray grit. */
const TONES = [
	[0.17, 0.13, 0.085],
	[0.22, 0.17, 0.11],
	[0.2, 0.178, 0.14],
] as const;
/** The sides of a patch, and its rings between the middle and the rim. */
const SIDES = 14;
const RINGS = 3;

/** One point of a sheet: where it lies, how far in from the edge, and its tone. */
function point(
	b: Build,
	ground: DirtGround,
	x: number,
	z: number,
	inside: number,
	lift: number,
	tone: readonly [number, number, number],
	y = ground.height(x, z),
): void {
	b.positions.push(x, y + lift, z);
	b.colors.push(tone[0], tone[1], tone[2]);
	b.uvs.push(inside, 0);
}

/** The strip of dark earth along the outer walls of every house that stands on open ground. */
function wallDirt(b: Build, lots: readonly DirtLot[], ground: DirtGround): void {
	for (const lot of lots) {
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const at = (u: number, v: number) =>
			[lot.x + u * cos + v * sin, lot.z - u * sin + v * cos] as const;
		const lift = LIFT + LIFT_SPREAD * placeShare(lot.x, lot.z, 101);
		const tone = TONES[placeShare(lot.x, lot.z, 102) < 0.6 ? 0 : 1] as (typeof TONES)[number];
		for (const [x0, z0, x1, z1] of HOUSE_KINDS[lot.kind]?.blocks ?? [])
			for (const [ax, az, bx, bz, nx, nz] of [
				[x0, z1, x1, z1, 0, 1],
				[x1, z1, x1, z0, 1, 0],
				[x1, z0, x0, z0, 0, -1],
				[x0, z0, x0, z1, -1, 0],
			] as const) {
				const count = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / WALL_STEP));
				let before = -1;
				for (let k = 0; k <= count; k++) {
					const [u, v] = [ax + ((bx - ax) * k) / count, az + ((bz - az) * k) / count];
					const [ox, oz] = at(u + nx * WALL_REACH, v + nz * WALL_REACH);
					const first = b.positions.length / 3;
					if (!ground.free(ox, oz) || lot.y - ground.height(ox, oz) > WALL_FOOT) {
						before = -1;
						continue;
					}
					// The strip starts a little inside the wall, so no gap opens at its foot. The ground
					// under the house is level, so the strip takes its height from just outside the wall.
					const [ix, iz] = at(u - nx * 0.1, v - nz * 0.1);
					const foot = ground.height(...at(u + nx * WALL_NEAR, v + nz * WALL_NEAR));
					const [mx, mz] = at(u + nx * WALL_MIDDLE, v + nz * WALL_MIDDLE);
					point(b, ground, ix, iz, WALL_REACH, lift, tone, foot);
					point(b, ground, mx, mz, WALL_REACH - WALL_MIDDLE, lift, tone);
					point(b, ground, ox, oz, 0, lift, tone);
					if (before >= 0)
						for (const k of [0, 1])
							b.indices.push(
								before + k,
								before + k + 1,
								first + k,
								first + k,
								before + k + 1,
								first + k + 1,
							);
					before = first;
				}
			}
	}
}

/** A round sheet of trodden earth, whose rim the shader tears. */
function patch(
	b: Build,
	ground: DirtGround,
	x: number,
	z: number,
	radius: number,
	salt: number,
): void {
	const middle = b.positions.length / 3;
	const lift = LIFT + LIFT_SPREAD * (1 + placeShare(x, z, salt));
	const tone = TONES[
		Math.floor(placeShare(x, z, salt + 1) * TONES.length)
	] as (typeof TONES)[number];
	point(b, ground, x, z, radius, lift, tone);
	for (let ring = 1; ring <= RINGS; ring++)
		for (let side = 0; side < SIDES; side++) {
			const way = (side / SIDES) * Math.PI * 2;
			const out = (ring / RINGS) * radius;
			point(b, ground, x + Math.cos(way) * out, z + Math.sin(way) * out, radius - out, lift, tone);
			const next = (side + 1) % SIDES;
			const [here, there] = [
				middle + 1 + (ring - 1) * SIDES + side,
				middle + 1 + (ring - 1) * SIDES + next,
			];
			if (ring === 1) b.indices.push(middle, there, here);
			else b.indices.push(here - SIDES, there - SIDES, here, here, there - SIDES, there);
		}
}

/**
 * All the dirt of a town as one mesh: the strips along its walls, a trodden patch before each door,
 * and patches on the open ground that `beside` names, such as the sides of the roads.
 */
export function dirtMesh(
	lots: readonly DirtLot[],
	ground: DirtGround,
	beside: readonly (readonly [x: number, z: number])[],
): Build {
	const b = build();
	wallDirt(b, lots, ground);
	for (const lot of lots) {
		const [across, forward] = DOORS[lot.kind] ?? [0, 4];
		const [cos, sin] = [Math.cos(lot.yaw), Math.sin(lot.yaw)];
		const out = forward + 1;
		const [x, z] = [lot.x + across * cos + out * sin, lot.z - across * sin + out * cos];
		if (ground.free(x, z) && Math.abs(ground.height(x, z) - lot.y) < WALL_FOOT)
			patch(b, ground, x, z, 0.95 + 0.35 * placeShare(x, z, 103), 104);
	}
	for (const [x, z] of beside)
		if (ground.free(x, z)) patch(b, ground, x, z, 0.5 + 0.85 * placeShare(x, z, 106), 107);
	return b;
}
