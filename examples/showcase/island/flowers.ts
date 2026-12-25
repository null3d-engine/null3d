// The meshes of the banks' wild flowers: poppies, chamomile, mallows and flowers gone dry. A clump
// has a rich form for a visitor who bends over it, a lighter one behind that and a plain one afar.

import { random } from '../../lib/procedural';
import { type Build, build, type Color, quad, skin, triangle } from './kit';
import { type Bloom, mixed } from './weeds';

type Spot = readonly [number, number, number];

/** What tells one wild flower's mesh from another's. */
interface FlowerForm {
	/** The petals, how wide each one is as half its angle, and how far they rise to the rim, by their length. */
	readonly petals: number;
	readonly half: number;
	readonly cup: number;
	/** The least length of a petal and how much longer one may be, in meters. */
	readonly size: readonly [number, number];
	readonly color: Color;
	/** The color of a flower's middle and of a head of seeds. */
	readonly heart: Color;
	/** The middle's size, by a petal's length. */
	readonly knob: number;
	/** One stalk in this many has only seeds. */
	readonly seeds: number;
	readonly stalk: Color;
	/** For petals that are broad, thin and creased, the color of their foot and of the stamens around the middle. */
	readonly dark?: Color;
}

export type FlowerKind = Bloom | 'dry';
/** The part of a clump that a mesh holds: its petals, or its stalks, middles, stamens and the petals' dark foot. */
export type FlowerPart = 'petals' | 'stalks';

/** How far each form of a clump lies off the first, in meters. */
export const FLOWER_ERRORS: readonly number[] = [0, 0.003, 0.008];
/** Each form's rows of points along a petal, by its length, and the points across it. The last has one face. */
const PETALS = {
	broad: [
		{ rows: [0.1, 0.4, 0.76, 1], across: 9 },
		{ rows: [0.12, 0.42, 0.74, 1], across: 5 },
	],
	narrow: [
		{ rows: [0.12, 0.5, 0.84, 1], across: 4 },
		{ rows: [0.16, 0.66, 1], across: 3 },
	],
} as const;
/** How much darker a broad petal's lengthwise veins are than the petal. */
const VEIN = 0.2;
/** The sides of a flower's middle and of a head of seeds in each form. */
const KNOB_SIDES = [8, 7] as const;
/** The rows of a flower's middle, and of a head of seeds under its flat crown, each as width and height by its size. */
const MIDDLE: readonly (readonly [number, number])[] = [
	[0.12, -1.3],
	[0.86, -0.75],
	[1, 0],
	[0.6, 0.7],
	[0, 0.9],
];
const SEED_HEAD: readonly (readonly [number, number])[] = [
	[0.14, -1.4],
	[0.5, -1.15],
	[0.92, -0.5],
	[1, 0.1],
	[0.78, 0.6],
	[0.56, 0.78],
	[0.8, 0.92],
	[0.74, 1],
	[0, 1.06],
];
const STAMENS = 14;

const FLOWERS: Readonly<Record<FlowerKind, FlowerForm>> = {
	/** Its copies' colors tint it. */
	dry: {
		petals: 11,
		half: 0.23,
		cup: 0.3,
		size: [0.016, 0.012],
		color: [1, 1, 1],
		heart: [0.52, 0.4, 0.16],
		knob: 0.26,
		seeds: 3,
		stalk: [0.62, 0.68, 0.42],
	},
	poppy: {
		petals: 4,
		half: 1.05,
		cup: 0.62,
		size: [0.028, 0.012],
		color: [0.6, 0.03, 0.012],
		heart: [0.13, 0.16, 0.07],
		knob: 0.15,
		seeds: 5,
		stalk: [0.2, 0.26, 0.09],
		dark: [0.025, 0.02, 0.024],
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
		half: 0.46,
		cup: 0.3,
		size: [0.02, 0.009],
		color: [0.42, 0.13, 0.5],
		heart: [0.6, 0.5, 0.5],
		knob: 0.16,
		seeds: 7,
		stalk: [0.2, 0.28, 0.1],
	},
};

/** The bow of a stalk: how far out from the root it stands, as a share of its flower's own place, by its height. */
const bow = (up: number): number => 0.15 + 0.45 * up + 0.4 * up ** 3;

/** A clump of one kind of flower in one of its forms, or one part of it: thin stalks that lean apart and nod. */
export function flowerClump(kind: FlowerKind, level = 0, part?: FlowerPart): Build {
	const form = FLOWERS[kind];
	const { petals, stalk, heart, dark, half } = form;
	const b = build();
	const next = random(919);
	const plain = level >= PETALS.broad.length;
	for (let k = 0; k < 4; k++) {
		const way = next() * Math.PI * 2;
		const lean = 0.05 + next() * 0.14;
		const tall = 0.2 + next() * 0.24;
		const [x, z] = [Math.cos(way) * lean, Math.sin(way) * lean];
		if (part !== 'petals') {
			if (level === 0)
				// A round stalk that thins toward its flower.
				skin(b, 5, 3, true, (row, i) => {
					const up = row / 4;
					const turn = way + (i / 3) * Math.PI * 2;
					const thick = 0.0017 - 0.0005 * up;
					const at = [
						x * bow(up) + Math.cos(turn) * thick,
						up * tall,
						z * bow(up) + Math.sin(turn) * thick,
					] as const;
					return { at, color: mixed([0, 0, 0], stalk, 0.75 + 0.35 * up) };
				});
			else {
				const [px, pz] = [-Math.sin(way) * 0.0022, Math.cos(way) * 0.0022];
				const steps = plain ? [0, 1] : [0, 0.45, 0.8, 1];
				steps.slice(1).forEach((up, q) => {
					const low = steps[q] as number;
					const [a, c] = [bow(low), bow(up)];
					quad(
						b,
						[x * a - px, low * tall, z * a - pz],
						[x * a + px, low * tall, z * a + pz],
						[x * c + px, up * tall, z * c + pz],
						[x * c - px, up * tall, z * c - pz],
						stalk,
					);
				});
			}
		}
		const wide = form.size[0] + next() * form.size[1];
		const tone = 0.85 + next() * 0.35;
		// Each head nods its own way.
		const [nod, side] = [(next() - 0.5) * 1.5, (next() - 0.5) * 1.5];
		const head = (a: number, out: number, up: number): Spot => {
			const [ox, oz] = [Math.cos(a) * out, Math.sin(a) * out];
			return [x + ox - nod * up, tall + up + ox * nod + oz * side, z + oz - side * up];
		};
		const seeded = (k + 1) % form.seeds === 0;
		for (let q = 0; q < petals; q++) {
			// Every form draws the same numbers, so its flowers stand as the others' do.
			const a = way + ((q + 0.3 * next()) / petals) * Math.PI * 2;
			const droop = wide * (form.cup + 0.35 * next());
			const shade = tone * (0.85 + 0.2 * next());
			const [wave, inner] = [next() * 6, (q % 2) * wide * 0.05];
			if (seeded) continue;
			/** A point of the petal, by its distance out and its place across, from -1 to 1. */
			const petal = (out: number, t: number, over = 0): Spot => {
				const blunt = dark ? 0.24 : Math.min(0.2, half * 0.6);
				// A broad petal opens toward a torn rim and has fine creases. A narrow one keeps its width
				// over most of its length, so it laps its neighbors by the middle.
				const torn = dark ? 0.05 * Math.sin(t * 9 + wave) + 0.03 * Math.sin(t * 17 + 2 * wave) : 0;
				const reach = wide * out * (1 - blunt * t * t * out + torn * out ** 4);
				const spread = half * t * (dark ? 0.72 + 0.28 * out : 1.9 - 0.95 * out);
				const waves = dark
					? 0.07 * Math.sin(t * 4.2 + wave) + 0.022 * Math.sin(t * 13 + 3 * out + 2 * wave)
					: 0.06 * t * t;
				const curl = dark ? 0.12 * Math.max(0, out - 0.7) : 0.25 * Math.max(0, out - 0.6);
				const lift = droop * out ** 1.5 + inner + over + wide * (waves * out * out - curl);
				return head(a + spread, reach, lift);
			};
			if (plain) {
				if (part === 'stalks') continue;
				const color = mixed([0, 0, 0], form.color, shade * 0.95);
				if (dark) quad(b, petal(0, 0), petal(0.9, 1), petal(1, 0), petal(0.9, -1), color);
				else triangle(b, petal(0, 0), petal(1, 1), petal(1, -1), color);
				continue;
			}
			if (part !== 'stalks') {
				const { rows, across } = PETALS[dark ? 'broad' : 'narrow'][level] as {
					rows: readonly number[];
					across: number;
				};
				skin(b, rows.length, across, false, (row, i) => {
					const [out, t] = [rows[row] as number, (i / (across - 1)) * 2 - 1];
					const vein = dark && level === 0 && i % 2 === 1 ? VEIN * (1.15 - 0.6 * out) : 0;
					const lit = shade * (0.26 + 0.86 * out - 0.1 * t * t) * (1 - vein);
					return { at: petal(out, t), color: mixed([0, 0, 0], form.color, lit) };
				});
			}
			if (dark && part !== 'petals') {
				// The dark foot lies on the petal, with a round end.
				const points = level === 0 ? 7 : 5;
				const rim = Array.from({ length: points }, (_, i) => {
					const t = (i / (points - 1)) * 1.3 - 0.65;
					return petal(0.4 - 0.32 * t * t, t, wide * 0.025);
				});
				for (let i = 0; i + 1 < points; i++)
					triangle(b, petal(0.05, 0, wide * 0.015), rim[i + 1] as Spot, rim[i] as Spot, dark);
			}
		}
		if (part === 'petals') continue;
		const knob = wide * (seeded ? 0.42 : form.knob);
		if (plain) {
			for (let q = 0; q < 4; q++) {
				const [a, c] = [way + (q / 4) * Math.PI * 2, way + ((q + 1) / 4) * Math.PI * 2];
				const middle = dark ?? heart;
				triangle(b, head(c, knob, 0.001), head(a, knob, 0.001), head(0, 0, knob * 0.9), middle);
				triangle(b, head(a, knob, 0.001), head(c, knob, 0.001), head(0, 0, -knob * 1.4), stalk);
			}
			continue;
		}
		const rows = seeded ? SEED_HEAD : MIDDLE;
		const sides = KNOB_SIDES[level] as number;
		skin(b, rows.length, sides, true, (row, i) => {
			const [out, up] = rows[row] as readonly [number, number];
			// A head of seeds has shallow ribs from its foot to its crown.
			const rib = 1 + (seeded ? 0.07 : 0.03) * (i % 2);
			const at = head(way + (i / sides) * Math.PI * 2, knob * out * rib, knob * up);
			return { at, color: mixed(stalk, heart, up < -0.5 ? 0 : up < 0 ? 0.6 : 1) };
		});
		if (dark && !seeded) {
			// The stamens stand around the middle as a loose dark tuft, each a thread with its grain of pollen.
			const count = level === 0 ? STAMENS : 9;
			for (let i = 0; i < count; i++) {
				const turn = way + i * 2.4;
				const out = wide * (0.2 + 0.13 * ((i * 0.618) % 1));
				const up = wide * (0.2 + 0.12 * ((i * 0.382) % 1));
				const thin = (level === 0 ? 0.0004 : 0.0009) / out;
				const grain = level === 0 ? 0.0011 : 0.0018;
				triangle(
					b,
					head(turn, wide * 0.08, 0),
					head(turn + thin, out, up),
					head(turn - thin, out, up),
					dark,
				);
				const [tip, wing] = [head(turn, out, up + grain), grain / out];
				triangle(b, tip, head(turn + wing, out, up), head(turn - wing, out, up), dark);
				triangle(
					b,
					head(turn, out, up - grain),
					head(turn - wing, out, up),
					head(turn + wing, out, up),
					dark,
				);
			}
		}
	}
	return b;
}
