// Where the add-ons park lies and where each exhibit stands, the ground's height under the park, the
// hills behind it, and the quality presets' counts. The page and every exhibit module import it,
// so it holds numbers and pure functions only.
import type { QualityPreset } from '@null3d/engine';
import { smooth } from '../../../lib/util.ts';
import { POND } from '../../world.ts';

/** The park's rectangle, which the city's ground leaves open for the park's own lawn. */
export const PARK = { x0: -60, x1: 160, z0: 556, z1: 720 } as const;
/** The water's surface height, which the one water of the page shares with the city's river. */
export const WATER_LEVEL = -0.4;

type Spot = readonly [x: number, z: number];
/** Where the stop's camera stands, over the city's edge road, from its pose in the stops table. */
export const EYE: Spot = [1.4, 571.6];

/** Where each exhibit stands. Each sits where the stop's camera sees it beside the card's text. */
export const AT = {
	fall: [29.7, 655.5],
	car: [44.5, 616],
	fire: [57, 648],
	scan: [57, 678],
	screen: [95, 668],
	/** The meadow's middle, and the place its label hangs over. */
	meadow: [68, 648],
	meadowLabel: [86, 702],
	/** The security camera on its pole at the park's east edge, which looks back across it. */
	cctv: [150, 594],
} as const satisfies Record<string, Spot>;

/** The turn about the vertical that makes an object's front (+z) face the stop's camera. */
export const facing = ([x, z]: Spot) => Math.atan2(EYE[0] - x, EYE[1] - z);

/** The water's height at the waterfall's lip, on top of its ledge. */
export const LIP_LEVEL = 5.6;
/** The way the waterfall's water runs over its lip: from the pond's far edge toward its middle. */
export const FALL_DIR: Spot = [POND.centre[0] - AT.fall[0], POND.centre[1] - AT.fall[1]];

/** The paths' middle lines, as [x, z] points, and their half width in meters. */
const PATHS: readonly (readonly (readonly [number, number])[])[] = [
	// From the city's edge road into the park, to the ring round the pond.
	[
		[16, 556],
		[19, 590],
		[22, 617],
	],
	// East from the ring past the fire to the screen, and on to the park's east edge.
	[
		[47, 638],
		[66, 640],
		[84, 652],
		[92, 662],
	],
	[
		[66, 640],
		[92, 618],
		[150, 604],
	],
];
const PATH_HALF = 1.7;
/** The ring path's distance from the pond's middle. */
const RING = POND.radius + 5;

/** The distance from a point to a segment. */
function toSegment(x: number, z: number, a: readonly [number, number], b: readonly [number, number]): number {
	const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
	const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
	return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}

/** How much a point lies on a path, from 0 off it to 1 in its middle. */
export function onPath(x: number, z: number): number {
	let d = Math.abs(pondDistance(x, z) - RING);
	// The ring opens where the waterfall's ledge stands on it.
	const [ox, oz] = [x - POND.centre[0], z - POND.centre[1]];
	if ((ox * -FALL_DIR[0] + oz * -FALL_DIR[1]) / (Math.hypot(ox, oz) * Math.hypot(...FALL_DIR)) > 0.8) d = Infinity;
	for (const line of PATHS) for (let i = 1; i < line.length; i++) d = Math.min(d, toSegment(x, z, line[i - 1]!, line[i]!));
	return 1 - smooth(PATH_HALF - 0.4, PATH_HALF + 0.4, d);
}

/** The meadow's square, where the grass add-on grows its tufts: its middle and side. */
export const MEADOW = { x: AT.meadow[0], z: AT.meadow[1], size: 70 } as const;

/** Ground that the meadow leaves bare: the pond, the paths and the exhibits' feet. */
export function bare(x: number, z: number): boolean {
	if (pondDistance(x, z) < POND.radius + 2.5) return true;
	if (onPath(x, z) > 0.2) return true;
	const near = (spot: readonly [number, number], r: number) => (x - spot[0]) ** 2 + (z - spot[1]) ** 2 < r * r;
	return near(AT.fire, 6) || near(AT.car, 8) || near(AT.screen, 4) || near(AT.fall, 9) || near(AT.scan, 19);
}

/** How much a point lies in the meadow, from 0 outside it to 1 inside, softened over a few meters. */
export function inMeadow(x: number, z: number): number {
	const half = MEADOW.size / 2;
	const edge = Math.max(Math.abs(x - MEADOW.x), Math.abs(z - MEADOW.z));
	const square = smooth(half, half - 4, edge);
	const clear = Math.min(smooth(POND.radius + 2, POND.radius + 5, pondDistance(x, z)), 1 - onPath(x, z));
	return square * clear;
}

/** How far a point lies from the pond's middle, in meters. */
export const pondDistance = (x: number, z: number) => Math.hypot(x - POND.centre[0], z - POND.centre[1]);

/**
 * The lawn's height: flat at the city's ground, with the pond's basin dug below the water. The bank
 * meets the water at the pond's shore, and the bed reaches the pond's depth in its middle.
 */
export function lawnHeight(x: number, z: number): number {
	const d = pondDistance(x, z);
	const r = POND.radius;
	if (d < r) return WATER_LEVEL - (POND.depth - 0.25) * smooth(r, r * 0.45, d) - 0.25 * smooth(r, r - 2, d);
	return WATER_LEVEL * (1 - smooth(r, r + 4, d));
}

/** Value noise from -1 to 1, from integer hashes so every device draws the same hills. */
function noise(x: number, y: number): number {
	const hash = (a: number, b: number) => {
		let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
		h = Math.imul(h ^ (h >>> 13), 1274126177);
		return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
	};
	const xi = Math.floor(x);
	const yi = Math.floor(y);
	const u = smooth(0, 1, x - xi);
	const v = smooth(0, 1, y - yi);
	const a = hash(xi, yi) + (hash(xi + 1, yi) - hash(xi, yi)) * u;
	const b = hash(xi, yi + 1) + (hash(xi + 1, yi + 1) - hash(xi, yi + 1)) * u;
	return (a + (b - a) * v) * 2 - 1;
}

/** The terrain's side, in meters. The terrain add-on centres its ground on the origin. */
export const TERRAIN_SIZE = 3400;

/**
 * The hills' height. They rise out of the city's flat ground beyond the park, peak in a broad band
 * and fall away before the terrain's edge. Low ground sinks a little below the city's ground, so
 * the two never draw at one height, and the ground under the city and the park sinks deep.
 */
export function hillHeight(x: number, z: number): number {
	const band = smooth(840, 1180, z) * (1 - smooth(1500, 1690, z)) * (1 - smooth(1300, 1650, Math.abs(x)));
	let n = 0;
	let amplitude = 0.5;
	let scale = 0.0024;
	for (let o = 0; o < 5; o++) {
		n += amplitude * noise(x * scale + 17, z * scale - 9);
		amplitude *= 0.5;
		scale *= 2.1;
	}
	const hill = Math.max(0, (0.45 + n) * 190 * band);
	const ground = hill - 3 + 3 * smooth(0, 8, hill);
	return -40 + (ground + 40) * smooth(700, 780, z);
}

/** The counts that each quality preset draws. Phones run Low. */
export interface ParkCounts {
	/** The grass add-on's tufts at its High share; it draws a share of them on other presets. */
	grass: number;
	/** The blades in each tuft, which the meadow fixes when it builds. */
	blades: number;
	/** The far forest's impostor cards on the hills. */
	forest: number;
	/** The swaying pines round the meadow. */
	pines: number;
	/** The most splats of the scan that draw. */
	splats: number;
	/** The fire's particles, as a share of its full rates. */
	fire: number;
	/** The security camera's picture: its width in pixels, and the frames between two draws. */
	feed: readonly [width: number, every: number];
}

export const COUNTS: Readonly<Record<QualityPreset, ParkCounts>> = {
	low: { grass: 9000, blades: 7, forest: 1400, pines: 16, splats: 35000, fire: 0.5, feed: [320, 6] },
	medium: { grass: 14000, blades: 9, forest: 2400, pines: 26, splats: 60000, fire: 0.75, feed: [384, 5] },
	high: { grass: 18000, blades: 11, forest: 3600, pines: 34, splats: 90000, fire: 1, feed: [512, 4] },
	ultra: { grass: 20000, blades: 12, forest: 4800, pines: 40, splats: 90000, fire: 1, feed: [512, 3] },
};

/** The counts of the light scene, which a weak device gets: a small meadow and scan, and a slow feed. */
export const LITE_COUNTS: ParkCounts = {
	grass: 2500,
	blades: 5,
	forest: 600,
	pines: 6,
	splats: 12000,
	fire: 0.25,
	feed: [256, 10],
};
