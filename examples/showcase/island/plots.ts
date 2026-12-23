// The plots of worked land on the island's open ground: gardens planted in rows, plowed fields and dry
// grass, with trodden strips between them. The ground's splat map and the plants both read them.
import { math } from '@null3d/engine';
import { Noise } from '../../lib/procedural';

const noise = new Noise(59);
const { smoothstep } = math;
const { hypot } = Math;

/** The size of a plot of land, in meters, and how far its sides wander. */
const PLOT = 26;
const PLOT_WANDER = 7;
/** The distance between the rows of a planted plot, in meters. */
const ROW_SPACING = 5;
/** The share of the plots that are planted in rows. */
const GARDENS = 0.34;
/** The half width of the trodden strip between two plots, in meters. */
const BALK = 1.1;

/** What a plot does to the open ground at a place. */
export interface Plot {
	/** The share of green and dark soil that takes the dry grass's place, from 0 to 1. */
	green: number;
	/** The share of pale trodden earth, from 0 to 1. */
	bare: number;
	/** How near the place lies to the middle of a planted row, from 0 to 1, and 0 off the gardens. */
	row: number;
	/** The plot's own number from 0 to 1, which every place in it shares. */
	use: number;
}

/** One number from 0 to 1 for a plot, by its cell and a channel. */
function plotNumber(i: number, k: number, channel: number): number {
	const n = Math.imul(i * 73856093 + channel * 83492791, 19349663) ^ Math.imul(k, 2654435761);
	return (Math.imul(n ^ (n >>> 15), 2246822519) >>> 0) / 4294967296;
}

/**
 * The plot that a place of open ground lies in, by its nearest middle: a garden with green rows, a
 * bare field with furrows, or dry grass, with a trodden strip where two plots meet.
 */
export function plotAt(x: number, z: number, out: Plot): void {
	const u = (x + PLOT_WANDER * noise.fbm2(x * 0.03 + 17, z * 0.03, 2)) / PLOT;
	const v = (z + PLOT_WANDER * noise.fbm2(x * 0.03, z * 0.03 + 71, 2)) / PLOT;
	const [i0, k0] = [Math.floor(u), Math.floor(v)];
	let nearest = Infinity;
	let second = Infinity;
	let [i, k] = [i0, k0];
	for (let a = i0 - 1; a <= i0 + 1; a++)
		for (let b = k0 - 1; b <= k0 + 1; b++) {
			const away = hypot(a + plotNumber(a, b, 0) - u, b + plotNumber(a, b, 1) - v);
			if (away < nearest) {
				second = nearest;
				nearest = away;
				[i, k] = [a, b];
			} else if (away < second) second = away;
		}
	const use = plotNumber(i, k, 2);
	const turn = plotNumber(i, k, 3) * Math.PI;
	const across = (x * Math.cos(turn) + z * Math.sin(turn)) * ((2 * Math.PI) / ROW_SPACING);
	const row = smoothstep(Math.sin(across), -0.3, 0.6);
	const strip = 1 - smoothstep((second - nearest) * PLOT * 0.5, BALK * 0.4, BALK * 1.4);
	out.green = use < GARDENS ? 0.35 + 0.55 * row : use < 0.5 ? 0.6 : use > 0.82 ? 0.15 : 0;
	out.bare = use > 0.82 ? 0.45 + 0.35 * row : 0;
	out.green *= 1 - strip;
	out.bare = Math.max(out.bare, 0.55 * strip);
	out.row = use < GARDENS ? row * (1 - strip) : 0;
	out.use = use;
}

/** The distance between two plants along a row, and between two rows of places, in meters. */
const PLANT_STEP = 1.05;
/** How near a row's middle a place must lie to take a plant. */
const ON_ROW = 0.93;
/** The greens of one garden's crop: herbs, vegetables and young vines. */
const CROPS = [
	[0.2, 0.3, 0.08],
	[0.13, 0.22, 0.07],
	[0.27, 0.33, 0.13],
	[0.17, 0.25, 0.13],
] as const;

/** One plant of a garden's row, in the shape that the scene's small growth stands in. */
export interface RowPlant {
	x: number;
	y: number;
	z: number;
	turn: number;
	scale: number;
	tint: readonly [number, number, number];
}

/** The plants of every garden inside a circle, on the open and gentle ground that `free` tells. */
export function gardenRows(
	{ x: cx, z: cz, radius }: { x: number; z: number; radius: number },
	height: (x: number, z: number) => number,
	free: (x: number, z: number) => boolean,
): RowPlant[] {
	const plants: RowPlant[] = [];
	const plot: Plot = { green: 0, bare: 0, row: 0, use: 0 };
	const count = Math.ceil(radius / PLANT_STEP);
	for (let i = -count; i <= count; i++)
		for (let k = -count; k <= count; k++) {
			const [own, tone] = [plotNumber(i, k, 5), plotNumber(i, k, 6)];
			const x = cx + (i + 0.5 * (own - 0.5)) * PLANT_STEP;
			const z = cz + (k + 0.5 * (tone - 0.5)) * PLANT_STEP;
			if (hypot(x - cx, z - cz) > radius) continue;
			plotAt(x, z, plot);
			if (plot.row < ON_ROW || !free(x, z)) continue;
			const crop = CROPS[Math.floor((plot.use / GARDENS) * CROPS.length)] ?? CROPS[0];
			const shade = 0.8 + 0.4 * tone;
			plants.push({
				x,
				y: height(x, z) - 0.04,
				z,
				turn: own * Math.PI * 2,
				scale: 0.28 + 0.22 * own,
				tint: [crop[0] * shade, crop[1] * shade, crop[2] * shade],
			});
		}
	return plants;
}
