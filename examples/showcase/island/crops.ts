// What grows in the kitchen gardens: tomatoes tied to sticks, heads of lettuce, beans that climb
// poles, and low gray herbs. Each is one mesh with plainer levels for the distance.
import { type Build, box, build, type Color, quad, triangle } from './kit';

/** The crops, in the order that a row's number names them. */
export const CROP_KINDS = ['tomato', 'lettuce', 'beans', 'herb'] as const;
export type CropKind = (typeof CROP_KINDS)[number];

/** How a crop is set out: the distance between two plants in a row, in meters. */
export const CROP_STEP: Record<CropKind, number> = {
	tomato: 0.62,
	lettuce: 0.44,
	beans: 0.58,
	herb: 0.55,
};

type Point = readonly [number, number, number];

const STICK: Color = [0.36, 0.27, 0.16];
const FRUIT: readonly Color[] = [
	[0.62, 0.05, 0.02],
	[0.66, 0.14, 0.03],
	[0.36, 0.38, 0.08],
];
const GREENS: Record<CropKind, Color> = {
	tomato: [0.1, 0.17, 0.045],
	lettuce: [0.2, 0.34, 0.085],
	beans: [0.12, 0.23, 0.05],
	herb: [0.21, 0.26, 0.17],
};

/** One number from 0 to 1 for a leaf, by its order and a channel. */
const own = (k: number, channel: number): number => {
	const wave = Math.sin(k * 12.9898 + channel * 78.233) * 43758.5453;
	return wave - Math.floor(wave);
};

/** A color made lighter or darker. */
const shade = ([r, g, b]: Color, by: number): Color => [r * by, g * by, b * by];

/**
 * One leaf from its stalk to its tip, folded along its middle and bent down toward the tip. `way` is
 * its turn about the upright, `rise` its slope at the stalk and `droop` how much of it the tip loses.
 * `blunt` is the tip's width as a share of the leaf's, and 0 for a pointed leaf.
 */
function leaf(
	b: Build,
	[x, y, z]: Point,
	way: number,
	rise: number,
	droop: number,
	long: number,
	wide: number,
	color: Color,
	fine: boolean,
	blunt = 0,
): void {
	const [cos, sin] = [Math.cos(way), Math.sin(way)];
	const flat = Math.sqrt(Math.max(0.05, 1 - rise * rise));
	const mid = (t: number): Point => [
		x + cos * flat * long * t,
		y + long * (rise * t - droop * t * t),
		z + sin * flat * long * t,
	];
	const side = (t: number, s: number): Point => {
		const [mx, my, mz] = mid(t);
		return [mx - sin * s * wide * 0.5, my + wide * 0.16, mz + cos * s * wide * 0.5];
	};
	if (!fine) {
		quad(b, mid(0), side(0.5, -1), mid(1), side(0.5, 1), color);
		return;
	}
	const pale = shade(color, 1.16);
	for (const s of [-1, 1]) {
		const tone = s < 0 ? color : pale;
		triangle(b, mid(0), side(0.32, s), mid(0.4), tone);
		if (blunt === 0) quad(b, mid(0.4), side(0.32, s), side(0.68, s * 0.8), mid(1), tone);
		else {
			// The rim of a broad leaf stands up in a frill.
			quad(b, mid(0.4), side(0.32, s), side(0.72, s * 1.1), mid(0.8), tone);
			quad(b, mid(0.8), side(0.72, s * 1.1), side(1.04, s * blunt), mid(0.96), shade(tone, 1.2));
		}
	}
}

/** A small round fruit. */
function fruit(b: Build, [x, y, z]: Point, r: number, color: Color): void {
	const ring = [0, 1, 2, 3, 4].map((k): Point => {
		const a = (k * Math.PI * 2) / 5;
		return [x + Math.cos(a) * r, y, z + Math.sin(a) * r];
	});
	ring.forEach((p, k) => {
		const q = ring[(k + 1) % ring.length] as Point;
		triangle(b, [x, y + r * 0.85, z], q, p, shade(color, 1.1));
		triangle(b, [x, y - r * 0.85, z], p, q, shade(color, 0.7));
	});
}

/** How many leaves each crop has at its three levels, from the nearest. */
const LEAVES: Record<CropKind, readonly [number, number, number]> = {
	tomato: [74, 20, 4],
	lettuce: [34, 10, 3],
	beans: [62, 18, 4],
	herb: [120, 30, 4],
};

/** Builds one plant of a crop at a level, in meters, with its root at the origin. */
export function crop(kind: CropKind, level: 0 | 1 | 2): Build {
	const b = build();
	const fine = level === 0;
	const count = LEAVES[kind][level];
	const green = GREENS[kind];
	// Fewer leaves are larger, so a plain level covers the same ground as the full one.
	const grown = Math.sqrt(LEAVES[kind][0] / count) * (level === 0 ? 1 : 0.8);
	if ((kind === 'tomato' || kind === 'beans') && level < 2) {
		const high = kind === 'beans' ? 1.75 : 1.25;
		box(b, -0.012, 0, -0.012, 0.012, high, 0.012, STICK);
	}
	for (let k = 0; k < count; k++) {
		const t = (k + 0.5) / count;
		const way = k * 2.399963 + own(k, 1);
		const tone = 0.72 + 0.5 * own(k, 2);
		if (kind === 'lettuce') {
			// The outer leaves lie flat and dark, and the heart stands up pale.
			const heart = 1 - t;
			leaf(
				b,
				[Math.cos(way) * 0.02 * t, 0.03 + 0.05 * heart, Math.sin(way) * 0.02 * t],
				way,
				0.25 + 0.65 * heart,
				0.12 + 0.3 * t,
				(0.09 + 0.09 * t) * (level === 2 ? 1.2 : 1),
				(0.13 + 0.07 * own(k, 3)) * Math.min(1.6, grown),
				shade(green, (0.62 + 0.55 * heart) * tone),
				fine,
				0.75,
			);
			continue;
		}
		if (kind === 'herb') {
			const out = Math.sqrt(own(k, 4)) * 0.17;
			leaf(
				b,
				[Math.cos(way) * out, 0.04 + 0.24 * t * (1 - out * 2.2), Math.sin(way) * out],
				way,
				0.75,
				0.15,
				0.11 * grown,
				0.028 * grown,
				shade(green, (0.6 + 0.5 * t) * tone),
				fine,
			);
			continue;
		}
		// Leaves stand round the stick from the foot up, and the plant narrows to its top.
		const beans = kind === 'beans';
		const high = 0.1 + (beans ? 1.6 : 1.1) * t;
		const reach = (beans ? 0.11 : 0.2) * (1.1 - 0.7 * t) * (0.35 + 0.8 * own(k, 5));
		leaf(
			b,
			[Math.cos(way) * reach, high, Math.sin(way) * reach],
			way + 1.2 * (own(k, 6) - 0.5),
			0.15 + 0.3 * own(k, 7),
			0.55,
			(beans ? 0.12 : 0.15) * grown,
			(beans ? 0.1 : 0.07) * grown,
			shade(green, (0.68 + 0.45 * t) * tone),
			fine,
		);
	}
	if (kind === 'tomato' && level < 2)
		for (let k = 0; k < (fine ? 9 : 4); k++) {
			const way = k * 2.1;
			const color = FRUIT[k % FRUIT.length] as Color;
			fruit(
				b,
				[Math.cos(way) * 0.17, 0.25 + 0.085 * k * (fine ? 1 : 2), Math.sin(way) * 0.17],
				0.034 * (fine ? 1 : 1.2),
				color,
			);
		}
	return b;
}
