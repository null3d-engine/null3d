// The garden's leafy ground plants, built leaf by leaf: ferns, whose arching fronds carry pairs of
// leaflets, hostas, whose ribbed leaves bow over on their stalks, low shrubs and round clipped ones.
// Each kind comes in a few shapes, so no two neighbours look alike. Each vertex carries its color: deep green at the foot, more yellow
// toward the light, and brown at the tips of the older leaves.
import { type MeshArrays, math } from '@null3d/engine';
import { random } from '../../lib/procedural';
import { LEAF_FILL, type LeafCell, leafPlace } from './foliage';

type Vec = readonly [number, number, number];

/** The shapes that each kind of leafy plant comes in. */
export const LEAFY_SHAPES = 3;
/**
 * How far each simpler level strays from the full plant, in meters, which sets how far away the
 * engine draws it.
 */
export const LEAFY_ERRORS = [0.014, 0.028] as const;
/** A plant's level of detail: the full plant, then two simpler ones. The low shrub has one more. */
export type LeafyLevel = 0 | 1 | 2;

/** Linear colors of the leaves: in the plant's heart, in the light, and where a leaf has withered. */
const LEAF = {
	fern: { deep: [0.02, 0.05, 0.012], fresh: [0.075, 0.15, 0.026], dry: [0.15, 0.075, 0.026] },
	hosta: { deep: [0.017, 0.045, 0.014], fresh: [0.052, 0.112, 0.03], dry: [0.16, 0.1, 0.034] },
} as const;

/** The place in the leaves' picture that leaves a color as it is. */
const PLAIN = leafPlace('plain', 0.5, 0);

/** Points a plant's triangles are gathered in, with a normal and a color for each vertex. */
class Leaves {
	private readonly positions: number[] = [];
	private readonly normals: number[] = [];
	private readonly colors: number[] = [];
	private readonly uvs: number[] = [];
	private readonly indices: number[] = [];

	/** Adds a vertex and gives its index. `uv` is its place in the leaves' picture, plain if none is given. */
	add(at: Vec, normal: Vec, color: Vec, uv: readonly [number, number] = PLAIN): number {
		this.positions.push(...at);
		// A leaf is lit from the sky it lies open to, so its normal leans up from its own face.
		const [x, y, z] = [normal[0], normal[1] + 0.35, normal[2]];
		const size = Math.hypot(x, y, z) || 1;
		this.normals.push(x / size, y / size, z / size);
		this.colors.push(...color);
		this.uvs.push(...uv);
		return this.positions.length / 3 - 1;
	}

	/** Adds a triangle. */
	face(a: number, b: number, c: number): void {
		this.indices.push(a, b, c);
	}

	/** The mesh. The vertices carry the plant's colors, and the leaves' picture goes over them. */
	arrays(): MeshArrays {
		return {
			positions: new Float32Array(this.positions),
			normals: new Float32Array(this.normals),
			colors: new Float32Array(this.colors),
			uvs: new Float32Array(this.uvs),
			indices: new Uint32Array(this.indices),
		};
	}
}

const mix = (a: Vec, b: Vec, t: number): Vec => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t,
	a[2] + (b[2] - a[2]) * t,
];

/** The middle line of a leaf that rises from the foot at `rise` radians and bows over to `fall`. */
function arch(heading: number, length: number, rise: number, fall: number, steps: number) {
	const points: { at: Vec; along: Vec; up: Vec }[] = [];
	let [out, y] = [0.015, 0];
	for (let k = 0; k <= steps; k++) {
		const angle = rise + (fall - rise) * (k / steps) ** 1.25;
		const [c, s] = [Math.cos(angle), Math.sin(angle)];
		const [hx, hz] = [Math.cos(heading), Math.sin(heading)];
		points.push({
			at: [hx * out, y, hz * out],
			along: [hx * c, s, hz * c],
			up: [-hx * s, c, -hz * s],
		});
		out += (c * length) / steps;
		y += (s * length) / steps;
	}
	return points;
}

/** The pairs of leaflets on a fern's frond, at each level. */
const PAIRS = [15, 8, 5] as const;

/** One shape of fern: fronds in a ring, the young ones upright and the old ones low. */
export function fern(shape: number, level: LeafyLevel = 0): MeshArrays {
	const next = random(4100 + shape);
	const pairs = PAIRS[level];
	const leaves = new Leaves();
	const fronds = 9 + 2 * shape;
	for (let f = 0; f < fronds; f++) {
		const heading = ((f + 0.7 * next()) / fronds) * Math.PI * 2 * 1.62;
		// The outer fronds are older: longer, lower and drier at their ends.
		const age = (f + next()) / fronds;
		const length = (0.62 + 0.3 * next()) * (0.72 + 0.35 * age);
		const line = arch(heading, length, 1.35 - 0.55 * age, -0.15 - 0.75 * age, pairs);
		const wilt = age > 0.55 ? 0.25 + 0.75 * next() : 0.12 * next();
		const side: Vec = [-Math.sin(heading), 0, Math.cos(heading)];
		// The leaflets vary by a sequence of their own, so every level keeps the same fronds.
		const vary = random(4300 + shape * 40 + f);
		for (let k = level === 0 ? 2 : 1; k <= pairs; k++) {
			const s = k / pairs;
			const { at, along, up } = line[k] as (typeof line)[number];
			// A frond is widest a third of the way up and narrows to a point.
			const reach =
				length * 0.24 * Math.min(1, 0.35 + s * 2.2) * (1 - s ** 2.2) * (0.88 + 0.24 * vary()) +
				0.008;
			const half = (length / pairs) * 0.46;
			const dried = Math.min(1, Math.max(0, (s - 1 + 0.8 * wilt) * 2.4));
			const tone = mix(LEAF.fern.deep, LEAF.fern.fresh, Math.min(1, 0.2 + 0.9 * s));
			for (const hand of [-1, 1]) {
				// Each leaflet leans toward the frond's end and droops a little.
				const away: Vec = [
					side[0] * hand * 0.9 + along[0] * 0.42 - up[0] * 0.16,
					along[1] * 0.42 - up[1] * 0.16 - 0.06,
					side[2] * hand * 0.9 + along[2] * 0.42 - up[2] * 0.16,
				];
				const point = (d: number, w: number, lift: number): Vec => [
					at[0] + away[0] * d + along[0] * w + up[0] * lift,
					at[1] + away[1] * d + along[1] * w + up[1] * lift,
					at[2] + away[2] * d + along[2] * w + up[2] * lift,
				];
				const lean: Vec = [up[0] + side[0] * hand * 0.25, up[1], up[2] + side[2] * hand * 0.25];
				const end = mix(tone, LEAF.fern.dry, Math.min(1, dried + 0.35 * wilt));
				const body = mix(tone, LEAF.fern.dry, dried);
				if (level === 2) {
					// Far off, one triangle carries a whole leaflet.
					const foot = leaves.add(point(0, -half, 0), lean, mix(LEAF.fern.deep, body, 0.75));
					const back = leaves.add(point(reach * 0.12, half * 1.3, 0), lean, body);
					leaves.face(foot, back, leaves.add(point(reach, half * 0.3, -0.12 * reach), lean, end));
					continue;
				}
				const root = leaves.add(point(0, 0, 0), lean, mix(LEAF.fern.deep, body, 0.6));
				const low = leaves.add(point(reach * 0.34, -half, 0.004), lean, body);
				const high = leaves.add(point(reach * 0.4, half, 0.004), lean, body);
				const tip = leaves.add(point(reach, half * 0.35, -0.12 * reach), lean, end);
				leaves.face(root, low, high);
				leaves.face(high, low, tip);
			}
		}
	}
	return leaves.arrays();
}

/**
 * The low shrub at each level: its leaves, how long each is as a share of the shrub's reach, how wide
 * for its length, and the sides of the dark hearts that fill its clumps.
 */
const SHRUB = [
	{ leaves: 360, long: 0.185, wide: 0.4, sides: 5 },
	{ leaves: 360, long: 0.185, wide: 0.4, sides: 5 },
	{ leaves: 160, long: 0.265, wide: 0.44, sides: 4 },
	{ leaves: 60, long: 0.43, wide: 0.5, sides: 3 },
] as const;
/**
 * The errors of the clipped shrub's lower levels, in meters: the first draws each leaf as one flat piece, and
 * the others hold fewer leaves.
 */
export const SHRUB_ERRORS = [0.005, ...LEAFY_ERRORS] as const;
/**
 * The same for the low shrub and the plant that hangs on the wall. Its lower levels draw each leaf as one bare triangle, so each waits until
 * that leaf is a few pixels long: nearer, a shrub at the cliff's edge would look cut from paper.
 */
export const LOW_SHRUB_ERRORS = [0.005, 0.033, 0.055] as const;
/** How far a shrub reaches at a size of one, and how high it stands, in meters. */
const SHRUB_ROOM = { reach: 0.62, height: 0.56 } as const;
/**
 * A shrub leaf's rows of points, seen close up: how far along the leaf each row lies and its share of
 * the leaf's light. The leaves' picture cuts the leaf's own outline out of them.
 */
const LEAF_ROWS = [
	[0, 0.6],
	[0.5, 1],
	[1, 1.2],
] as const;
/** How far a leaf's points stand past its outline, so the picture's cell lies wholly on them. */
const PAST = 1 / LEAF_FILL;
/** The share of the shrub's leaves that grow deep inside a clump, and the light that reaches them. */
const INNER = { every: 5, depth: 0.74, light: 0.4 } as const;
/** The clumps that a shrub's leaves gather in. */
const CLUMPS = 6;

const gray = (value: number): Vec => [value, value, value];

/** Where a shrub's leaf roots and which way it faces, with its size and its place in the shrub's order. */
interface LeafPlace {
	readonly root: Vec;
	/** The way out of the shrub's surface at its root, as a unit, with its turn, its rise and its run. */
	readonly out: Vec;
	readonly turn: number;
	readonly up: number;
	readonly flat: number;
	/** Its mean length in meters, and its half width as a share of its length. */
	readonly length: number;
	readonly wide: number;
	/** True for a leaf deep inside, which takes little light. */
	readonly inner: boolean;
	readonly k: number;
	readonly level: LeafyLevel | 3;
	/** Its turn on the surface from straight down, in radians, and how far it stands out: its own if none is given. */
	readonly swing?: number;
	readonly lean?: number;
	/** The share of the light that reaches it. */
	readonly lit?: number;
	/** How far its shading folds along the midrib and bows from the stalk to the tip: its level's own if none is given. */
	readonly bent?: { readonly fold: number; readonly bow: number };
	/** Its own color over the plant's: a young tip, or a leaf that has turned. */
	readonly hue?: Vec;
}

/** Adds one leaf of a shrub, at the detail of its level. */
function layLeaf(
	leaves: Leaves,
	next: () => number,
	{
		root,
		out,
		turn,
		up,
		flat,
		length: room,
		wide,
		inner,
		k,
		level,
		lit = 1,
		hue = [1, 1, 1],
		...own
	}: LeafPlace,
): void {
	// Each leaf leans half along the clump's surface and half away from it, its own way round.
	const swing = own.swing ?? (next() - 0.5) * 2.4;
	const [c, s] = [Math.cos(swing), Math.sin(swing)];
	const round: Vec = [-Math.sin(turn), 0, Math.cos(turn)];
	const down: Vec = [Math.cos(turn) * up, -flat, Math.sin(turn) * up];
	const lean = own.lean ?? 0.25 + 0.55 * next();
	const along = [0, 1, 2].map(
		(a) => (down[a] as number) * c + (round[a] as number) * s + lean * (out[a] as number),
	) as unknown as Vec;
	const side = [0, 1, 2].map(
		(a) => (round[a] as number) * c - (down[a] as number) * s,
	) as unknown as Vec;
	const long = along;
	const length = room * (0.75 + 0.45 * next());
	const half = length * wide;
	const light =
		(0.24 + 0.62 * Math.max(0, up)) * (0.65 + 0.7 * next()) * (inner ? INNER.light : 1) * lit;
	const point = (t: number, w: number, lift: number): Vec => [
		root[0] + along[0] * t * length + side[0] * w * half + out[0] * lift,
		root[1] + along[1] * t * length + side[1] * w * half + out[1] * lift,
		root[2] + along[2] * t * length + side[2] * w * half + out[2] * lift,
	];
	// Some leaves are yellower and some bluer than the rest.
	const warm = 0.3 * (((k * 0.618034) % 1) - 0.5);
	const shade = (value: number): Vec => [
		value * (1 + warm) * hue[0],
		value * hue[1],
		value * (1 - warm) * hue[2],
	];
	if (level > 1) {
		const tip = leaves.add(point(1, 0, 0), out, shade(light * 1.2));
		const left = leaves.add(point(0.42, -1, 0.1 * half), out, shade(light));
		const right = leaves.add(point(0.36, 1, 0.1 * half), out, shade(light * 0.8));
		leaves.face(left, right, tip);
		return;
	}
	// Close by, the leaf wears its picture. Its halves fold up from the midrib and its tip bows
	// down, so each half takes the light its own way. Farther off one flat piece carries it.
	const cell: LeafCell = k % 3 === 0 ? 'worn' : 'shrub';
	const { fold: folds, bow } = own.bent ?? { fold: level === 0 ? 0.45 : 0.2, bow: 0 };
	const curl = (0.12 + 0.2 * Math.abs(swing)) * half;
	const rows = level === 0 ? LEAF_ROWS : [LEAF_ROWS[0], LEAF_ROWS[2]];
	const across = level === 0 ? [-1, 0, 1] : [-1, 1];
	const grid = rows.map(([t, tone]) =>
		across.map((w) => {
			const open = [0, 1, 2].map(
				(a) =>
					(out[a] as number) -
					folds * w * (side[a] as number) +
					bow * (t - 0.4) * (long[a] as number),
			) as unknown as Vec;
			const along = 0.5 + (t - 0.5) * PAST;
			const fold = level === 0 ? 0.32 * half * Math.abs(w) : 0.1 * half;
			return leaves.add(
				point(along, w * PAST, fold - curl * along * along),
				open,
				// The picture is a little darker than the leaf's own color.
				shade(light * tone * 1.25),
				leafPlace(cell, along, w * PAST),
			);
		}),
	);
	for (let row = 1; row < grid.length; row++)
		for (let c = 1; c < across.length; c++) {
			const [from, to] = [grid[row - 1] as number[], grid[row] as number[]];
			leaves.face(from[c - 1] as number, from[c] as number, to[c - 1] as number);
			leaves.face(from[c] as number, to[c] as number, to[c - 1] as number);
		}
}

/** The share of a clipped shrub's leaves that have turned, and their color over the plant's. */
const TURNED = 0.045;
const RED: Vec = [2.3, 0.42, 0.7];
/**
 * The colors over the plant's that the leaves of a shrub in autumn take by turns: dark and withered,
 * the plant's own, a paler one, and three on the way from it to ochre and olive.
 */
const AUTUMN: readonly Vec[] = [
	[0.55, 0.5, 0.7],
	[1, 1, 1],
	[0.8, 1.15, 0.9],
	[1.3, 1.25, 1],
	[1.15, 1.9, 0.9],
	[0.75, 1.75, 0.95],
];
/** The autumn color of a shrub's leaf by its place in the shrub's order. */
const turned = (k: number): Vec => AUTUMN[Math.floor(((k * 0.569841) % 1) * AUTUMN.length)] as Vec;
/** A leaf's color over the plant's, from an old one at 0 to a young tip at 1: lighter and yellower. */
const young = (share: number): Vec => [
	0.72 + 0.95 * share,
	0.8 + 0.62 * share,
	0.95 - 0.25 * share,
];

/**
 * The clipped shrub at each level: its leaves, how long each is in meters, how wide for its length, the
 * sides and the rings of the dark heart under them, and the leaves that lie on the ground about it.
 */
const CLIPPED = [
	{ leaves: 4200, long: 0.06, wide: 0.4, sides: 14, rings: 7, fallen: 60 },
	{ leaves: 1500, long: 0.1, wide: 0.42, sides: 9, rings: 5, fallen: 60 },
	{ leaves: 640, long: 0.165, wide: 0.46, sides: 7, rings: 4, fallen: 0 },
	{ leaves: 220, long: 0.29, wide: 0.52, sides: 5, rings: 2, fallen: 0 },
] as const;
/**
 * The clipped shrub's forms at a size of one, one to a shape: its half width, its half height and how
 * high its middle stands, in meters; and how many swells its outline has, how far each stands out as a
 * share of the form, and how broad they are: the higher the power, the narrower.
 */
const FORMS = [
	{ wide: 0.72, high: 0.46, middle: 0.34, swells: 6, swell: 0.3, power: 5 },
	{ wide: 0.72, high: 0.36, middle: 0.28, swells: 8, swell: 0.26, power: 7 },
	{ wide: 0.6, high: 0.58, middle: 0.42, swells: 5, swell: 0.34, power: 4 },
] as const;
/**
 * The rosettes that a clipped shrub's leaves gather in: how many, the half angle that each covers in
 * radians, how far its middle stands out and how far the gaps between them lie in, as shares of the form;
 * the light left in those gaps; the rise of the lowest from the shrub's middle; how many leaves there are
 * to each that stands out from the surface; and how far in the dark heart lies.
 */
const ROSETTES = {
	count: 104,
	wide: 0.2,
	proud: 0.09,
	gap: 0.3,
	low: -0.6,
	standing: 4,
	heart: 0.8,
} as const;

/**
 * One shape of clipped shrub, as a clipped azalea grows: a low, lumpy cushion of small leaves in
 * rosettes, with dark gaps between them, over a dark heart, and a few dropped leaves about its foot. Its
 * colors are shades of gray, which each copy's own color tints. With `autumn`, its leaves turn one by
 * one, each in a color of its own.
 */
export function clippedShrub(shape: number, level: LeafyLevel | 3 = 0, autumn = false): MeshArrays {
	const { leaves: count, long, wide, sides, rings, fallen } = CLIPPED[level];
	const form = FORMS[shape % FORMS.length] as (typeof FORMS)[number];
	const leaves = new Leaves();
	const place = random(8300 + shape);
	/** The k-th of `n` ways out, spread evenly from the top down to `low`, and strayed a little. */
	const wayOut = (k: number, n: number, low: number, stray: number): Vec => {
		const up = 0.99 - (0.99 - low) * ((k + 0.5 + stray * (place() - 0.5)) / n);
		const turn = k * 2.39996 + stray * place();
		const flat = Math.sqrt(Math.max(0, 1 - up * up));
		return [Math.cos(turn) * flat, up, Math.sin(turn) * flat];
	};
	const swells = Array.from({ length: form.swells }, (_, k) => wayOut(k, form.swells, -0.1, 1));
	/** The shrub's surface in a direction, at a share of its form. */
	const surface = ([x, y, z]: Vec, share: number): Vec => {
		let most = 0;
		for (const [a, b, c] of swells) most = Math.max(most, x * a + y * b + z * c);
		const out = share * (1 - form.swell + form.swell * most ** form.power);
		return [
			x * out * form.wide,
			Math.max(-0.04, form.middle + y * out * form.high),
			z * out * form.wide,
		];
	};
	const heart = Array.from({ length: rings + 1 }, (_, ring) => {
		const fall = (ring / rings) * 2.4;
		const [up, flat] = [Math.cos(fall), Math.sin(fall)];
		return Array.from({ length: sides }, (_, k) => {
			const turn = (k / sides) * Math.PI * 2;
			const way: Vec = [Math.cos(turn) * flat, up, Math.sin(turn) * flat];
			return leaves.add(surface(way, ROSETTES.heart), way, gray(0.04 + 0.05 * Math.max(0, up)));
		});
	});
	for (let ring = 1; ring <= rings; ring++)
		for (let k = 0; k < sides; k++) {
			const [upper, lower] = [heart[ring - 1] as number[], heart[ring] as number[]];
			const beside = (k + 1) % sides;
			leaves.face(upper[k] as number, upper[beside] as number, lower[k] as number);
			leaves.face(upper[beside] as number, lower[beside] as number, lower[k] as number);
		}
	const rosettes = Array.from({ length: ROSETTES.count }, (_, k) => ({
		way: wayOut(k, ROSETTES.count, ROSETTES.low, 0.8),
		// Each rosette has its own size, height and light, so the surface is rough.
		size: 0.75 + 0.5 * place(),
		tone: 0.7 + 0.6 * place(),
	}));
	// The leaves are small, so one flat piece carries each of them however close the eye comes.
	const detail = level === 0 ? 1 : level;
	// The long leaves of the far levels root further in, so each level keeps the shrub's outline.
	const sunk = level < 2 ? 0.4 : 0.85;
	const next = random(8100 + shape);
	for (let k = 0; k < count; k++) {
		const { way, size, tone } = rosettes[k % rosettes.length] as (typeof rosettes)[number];
		// Where the leaf roots in its rosette: from 0 at the middle to 1 at the rim.
		const off = Math.sqrt(next());
		const round = next() * Math.PI * 2;
		const [wx, wy, wz] = way;
		const flatWay = Math.hypot(wx, wz) || 1;
		const [ux, uz] = [-wz / flatWay, wx / flatWay];
		const [vx, vy, vz] = [-wy * uz, wx * uz - wz * ux, wy * ux];
		const reach = ROSETTES.wide * size * off;
		const [a, b] = [Math.cos(round) * reach, Math.sin(round) * reach];
		const at = [wx + ux * a + vx * b, wy + vy * b, wz + uz * a + vz * b];
		const far = Math.hypot(at[0] as number, at[1] as number, at[2] as number);
		const out = at.map((part) => part / far) as unknown as Vec;
		const up = out[1];
		const flat = Math.sqrt(Math.max(0, 1 - up * up));
		const turn = Math.atan2(out[2], out[0]);
		// The leaves lie out from the rosette's middle, which stands proud, and sink into the gaps at its rim.
		const away = [out[0] - wx, out[1] - wy, out[2] - wz] as const;
		const down = away[0] * Math.cos(turn) * up - away[1] * flat + away[2] * Math.sin(turn) * up;
		const aside = -away[0] * Math.sin(turn) + away[2] * Math.cos(turn);
		const swing = Math.atan2(aside, down) + 1.1 * (next() - 0.5);
		const standing = level < 2 && k % ROSETTES.standing === 0;
		const lean = standing ? 1 + 0.9 * next() : 0.25 + 0.6 * (1 - off) + 0.3 * next();
		const share = 0.97 + ROSETTES.proud * size * (1 - 1.6 * off * off) - (sunk * long) / form.wide;
		// The leaves at a rosette's middle are the young ones. A few old ones have turned.
		const age = (k * 0.754878) % 1;
		const hue: Vec = autumn ? turned(k) : age < TURNED ? RED : young(0.25 + 0.75 * (1 - off) * age);
		layLeaf(leaves, next, {
			root: surface(out, share),
			out,
			turn,
			up,
			flat,
			length: long,
			wide,
			inner: false,
			k,
			level: detail,
			swing,
			lean,
			bent: { fold: 0.35 + 0.5 * age, bow: 0.5 + 0.9 * ((age * 7) % 1) },
			hue,
			lit: tone * (ROSETTES.gap + (1 - ROSETTES.gap) * (1 - off ** 3)),
		});
	}
	// The dropped leaves lie flat about the foot.
	for (let k = 0; k < fallen; k++) {
		const turn = next() * Math.PI * 2;
		const away = form.wide * (0.72 + 0.36 * next());
		layLeaf(leaves, next, {
			root: [Math.cos(turn) * away, 0.035, Math.sin(turn) * away],
			out: [0, 1, 0],
			turn,
			up: 1,
			flat: 0,
			length: 0.06,
			wide,
			inner: false,
			k: 0,
			level: 1,
			swing: next() * Math.PI * 2,
			lean: 0.05,
		});
	}
	return leaves.arrays();
}

/** One shape of low shrub in autumn, whose leaves turn one by one. */
export const autumnShrub = (shape: number, level: LeafyLevel | 3 = 0): MeshArrays =>
	shrub(shape, level, true);

/** One shape of azalea in autumn: a clipped shrub whose leaves turn one by one. */
export const azalea = (shape: number, level: LeafyLevel | 3 = 0): MeshArrays =>
	clippedShrub(shape, level, true);

/**
 * One shape of low shrub: clumps of overlapping leaves at uneven heights, each round a dark heart that
 * shows only as shade between the leaves. Its colors are shades of gray, which each copy's own color
 * tints. With `autumn`, its leaves turn one by one.
 */
export function shrub(shape: number, level: LeafyLevel | 3 = 0, autumn = false): MeshArrays {
	const { leaves: count, long, wide, sides } = SHRUB[level];
	const { reach, height } = SHRUB_ROOM;
	const leaves = new Leaves();
	const place = random(7300 + shape);
	/** Each clump's middle and its radius. The first stands in the middle and is the tallest. */
	const clumps = Array.from({ length: CLUMPS }, (_, k) => {
		const turn = k * 2.39996 + 0.9 * place();
		const out = k === 0 ? 0 : reach * (0.42 + 0.16 * place());
		const size = reach * (k === 0 ? 0.52 : 0.32 + 0.12 * place());
		const up = k === 0 ? height * 0.42 : height * (0.12 + 0.24 * place());
		return { at: [Math.cos(turn) * out, up, Math.sin(turn) * out] as Vec, size };
	});
	for (const { at, size } of clumps) {
		const heart = size * 0.62;
		const top = leaves.add([at[0], at[1] + heart, at[2]], [0, 1, 0], gray(0.09));
		const ring = Array.from({ length: sides }, (_, k) => {
			const turn = (k / sides) * Math.PI * 2;
			const [x, z] = [Math.cos(turn), Math.sin(turn)];
			return leaves.add([at[0] + x * heart, -0.04, at[2] + z * heart], [x, 0, z], gray(0.04));
		});
		ring.forEach((a, k) => {
			leaves.face(top, ring[(k + 1) % sides] as number, a);
		});
	}
	const next = random(7100 + shape);
	const room = clumps.reduce((sum, { size }) => sum + size * size, 0);
	for (const { at, size } of clumps) {
		const mine = Math.round((count * size * size) / room);
		for (let k = 0; k < mine; k++) {
			// The leaves spread evenly over the clump's upper side and overlap down it like shingles.
			const up = Math.min(0.98, Math.max(-0.12, 1.1 * ((k + 0.5) / mine) - 0.12));
			const turn = k * 2.39996 + 0.5 * next();
			const flat = Math.sqrt(1 - up * up);
			const out: Vec = [Math.cos(turn) * flat, up, Math.sin(turn) * flat];
			// Longer leaves root further in, so each level keeps the clump's outline.
			const inner = k % INNER.every === INNER.every - 1;
			const radius =
				(size * (0.98 + 0.2 * next()) - 0.45 * long * reach) * (inner ? INNER.depth : 1);
			const root: Vec = [
				at[0] + out[0] * radius,
				Math.max(-0.03, at[1] + out[1] * radius),
				at[2] + out[2] * radius,
			];
			layLeaf(leaves, next, {
				root,
				out,
				turn,
				up,
				flat,
				length: long * reach,
				wide,
				inner,
				k,
				level,
				...(autumn && { hue: turned(k) }),
			});
		}
	}
	return leaves.arrays();
}

/**
 * The forms of the plant that hangs on the wall, one to a shape: its shoots, how wide apart they root,
 * how far they turn to each side, how far out they reach, how far they first rise and how deep they
 * hang, in meters and radians. The first trails long shoots, the second is a loose tuft, and the third
 * hangs as a thin curtain.
 */
const HANGERS = [
	{ shoots: 9, across: 0.14, turn: 0.9, out: [0.16, 0.42], rise: 0.12, hang: [0.6, 2.6] },
	{ shoots: 13, across: 0.12, turn: 1.35, out: [0.25, 0.55], rise: 0.3, hang: [0.1, 0.7] },
	{ shoots: 10, across: 0.42, turn: 0.4, out: [0.08, 0.24], rise: 0.05, hang: [0.35, 1.8] },
] as const;
/**
 * The hanging plant at each level: the leaves to a meter of shoot, how long each is in meters, how wide
 * for its length, and the pieces that a shoot's stem is drawn in, none where it is too thin to see.
 */
const HANGING = [
	{ leaves: 46, long: 0.078, wide: 0.4, stem: 6 },
	{ leaves: 46, long: 0.078, wide: 0.4, stem: 3 },
	{ leaves: 20, long: 0.12, wide: 0.44, stem: 0 },
	{ leaves: 8, long: 0.19, wide: 0.52, stem: 0 },
] as const;
/**
 * How the hanging plant ages: the share of its shoots that have lost most of their leaves, the share of
 * the leaves that those keep, the share of the leaves that have browned near the root and at the tip,
 * and the color that they turn, over the plant's own.
 */
const WITHERED = {
	shoots: 0.22,
	keep: 0.3,
	leaves: [0.06, 0.26],
	brown: [1.75, 0.72, 0.55],
} as const;

/**
 * One shape of the plant that hangs on the cliff's wall. It roots at its own origin and grows toward +z:
 * loose shoots that reach out from the rock and bow down under their own weight, each with leaves down
 * both sides that grow smaller and yellower toward its tip. Its colors are shades of gray, which each
 * copy's own color tints.
 */
export function hanger(shape: number, level: LeafyLevel | 3 = 0): MeshArrays {
	const form = HANGERS[shape % HANGERS.length] as (typeof HANGERS)[number];
	const { leaves: dense, long, wide, stem } = HANGING[level];
	const leaves = new Leaves();
	const place = random(9100 + shape);
	const between = ([least, most]: readonly [number, number], share: number) =>
		least + (most - least) * share;
	let k = 0;
	for (let shoot = 0; shoot < form.shoots; shoot++) {
		const side = ((shoot + 0.5) / form.shoots) * 2 - 1;
		const turn = Math.PI / 2 - form.turn * (0.75 * side + 0.5 * (place() - 0.5));
		const out = between(form.out, place());
		const hang = between(form.hang, place() ** 1.4);
		const rise = form.rise * (0.4 + place());
		const foot = form.across * side;
		const sway = 0.1 * (place() - 0.5);
		const lit = 0.75 + 0.5 * place();
		const next = random(9300 + shape * 100 + shoot);
		/** The shoot's place at a share of its length: out and up at first, then ever steeper down. */
		const at = (t: number): Vec => {
			const reach = out * (1 - (1 - t) ** 2.2);
			const drift = sway * Math.sin(t * 4);
			return [
				foot + Math.cos(turn) * reach - Math.sin(turn) * drift,
				rise * 4 * t * (1 - t) * (1 - t) - hang * t ** 1.7,
				Math.sin(turn) * reach + Math.cos(turn) * drift,
			];
		};
		if (stem > 0) {
			const rows = Array.from({ length: stem + 1 }, (_, row) => {
				const t = row / stem;
				const half = 0.005 * (1 - 0.7 * t);
				const [x, y, z] = at(t);
				const face: Vec = [Math.cos(turn), 0.3, Math.sin(turn)];
				return [-1, 1].map((w) =>
					leaves.add(
						[x - Math.sin(turn) * half * w, y, z + Math.cos(turn) * half * w],
						face,
						gray(0.22 * lit),
					),
				);
			});
			for (let row = 1; row < rows.length; row++) {
				const [a, b, c, d] = [...(rows[row - 1] as number[]), ...(rows[row] as number[])];
				leaves.face(a as number, b as number, c as number);
				leaves.face(b as number, d as number, c as number);
			}
		}
		const kept = next() < WITHERED.shoots ? WITHERED.keep : 1;
		const count = Math.max(3, Math.round((out + hang) * dense * kept));
		for (let leaf = 0; leaf < count; leaf++, k++) {
			const t = 0.08 + 0.92 * ((leaf + 0.5) / count);
			const hand = leaf % 2 === 0 ? 1 : -1;
			// Near the root a leaf faces the sky, and down the hanging part it faces out from the rock.
			const up = 0.75 - 0.5 * t + 0.25 * (next() - 0.5);
			const flat = Math.sqrt(1 - up * up);
			const faces = turn + 0.7 * (next() - 0.5);
			layLeaf(leaves, next, {
				root: at(t),
				out: [Math.cos(faces) * flat, up, Math.sin(faces) * flat],
				turn: faces,
				up,
				flat,
				length: long * (1.2 - 0.55 * t) * (0.7 + 0.6 * next()),
				wide: wide * (0.8 + 0.4 * next()),
				inner: leaf % 7 === 6,
				k,
				level,
				swing: hand * (0.95 - 0.35 * t + 1.1 * (next() - 0.5)),
				lean: 0.05 + 0.75 * next(),
				bent: { fold: 0.25 + 0.6 * next(), bow: 0.9 * next() },
				lit: lit * (0.8 + 0.5 * t),
				hue:
					next() < math.lerp(...WITHERED.leaves, t)
						? WITHERED.brown
						: young(0.25 + 0.5 * t + 0.2 * (next() - 0.5)),
			});
		}
	}
	return leaves.arrays();
}

/** The steps along a hosta's leaf, and the points across it, at each level. */
const BLADES = [
	{ along: 6, across: 5 },
	{ along: 4, across: 3 },
	{ along: 2, across: 3 },
] as const;

/** One shape of hosta: a low mound of broad, ribbed leaves that bow over on their stalks. */
export function hosta(shape: number, level: LeafyLevel = 0): MeshArrays {
	const next = random(5200 + shape);
	const blade = BLADES[level];
	const leaves = new Leaves();
	const count = 13 + 4 * shape;
	for (let f = 0; f < count; f++) {
		const heading = f * 2.39996 + 0.5 * next();
		const age = (f + next()) / count;
		const stalk = 0.1 + 0.13 * age + 0.05 * next();
		const length = stalk + 0.2 + 0.1 * next();
		const width = (length - stalk) * (0.3 + 0.07 * next());
		const line = arch(heading, length, 1.3 - 0.45 * age, -0.35 - 0.7 * age, 9);
		const wilt = next() < 0.3 ? 0.4 + 0.6 * next() : 0;
		const side: Vec = [-Math.sin(heading), 0, Math.cos(heading)];
		const lit = 0.35 + 0.65 * next();
		const rows: number[][] = [];
		for (let k = 0; k <= blade.along; k++) {
			const t = k / blade.along;
			const place = (stalk + (length - stalk) * t) / length;
			const step = Math.min(8.999, place * 9);
			const [from, to] = [line[Math.floor(step)], line[Math.floor(step) + 1]] as [
				(typeof line)[number],
				(typeof line)[number],
			];
			const at = mix(from.at, to.at, step % 1);
			const up = mix(from.up, to.up, step % 1);
			// The blade is broad near its stalk, and its outline comes to a short point.
			const half = width * Math.sqrt(Math.max(0, 1 - (1.9 * t ** 0.8 - 0.9) ** 2)) + 0.0015;
			const row: number[] = [];
			for (let c = 0; c < blade.across; c++) {
				const u = (c / (blade.across - 1)) * 2 - 1;
				// The halves fold up from the midrib, and the edge waves.
				const lift =
					half * (0.42 * Math.abs(u) - 0.24 * u * u) + 0.006 * Math.sin(t * 14 + f) * u * u;
				const tone = mix(LEAF.hosta.deep, LEAF.hosta.fresh, lit * (0.35 + 0.65 * t));
				const dried = Math.min(1, Math.max(0, wilt * (1.7 * t - 0.75 + 0.6 * Math.abs(u))));
				row.push(
					leaves.add(
						[
							at[0] + side[0] * half * u + up[0] * lift,
							at[1] + up[1] * lift,
							at[2] + side[2] * half * u + up[2] * lift,
						],
						[up[0] - side[0] * u * 0.35, up[1], up[2] - side[2] * u * 0.35],
						mix(tone, LEAF.hosta.dry, dried).map((part) => part * 1.25) as unknown as Vec,
						leafPlace('hosta', t, u),
					),
				);
			}
			rows.push(row);
		}
		for (let k = 0; k < blade.along; k++)
			for (let c = 0; c < blade.across - 1; c++) {
				const [a, b] = [rows[k] as number[], rows[k + 1] as number[]];
				leaves.face(a[c] as number, b[c] as number, a[c + 1] as number);
				leaves.face(a[c + 1] as number, b[c] as number, b[c + 1] as number);
			}
		// Far off, the leaves hide their stalks.
		if (level === 2) continue;
		// The stalk is a narrow blade from the foot to the leaf.
		const last = Math.max(1, Math.round((stalk / length) * 9));
		let left = -1;
		let right = -1;
		for (let k = 0; k <= last; k++) {
			const { at, up } = line[k] as (typeof line)[number];
			const pair = [-1, 1].map((hand) =>
				leaves.add(
					[at[0] + side[0] * 0.006 * hand, at[1], at[2] + side[2] * 0.006 * hand],
					up,
					mix(LEAF.hosta.deep, LEAF.hosta.fresh, 0.5),
				),
			) as [number, number];
			if (k > 0) {
				leaves.face(left, pair[0], right);
				leaves.face(right, pair[0], pair[1]);
			}
			[left, right] = pair;
		}
	}
	return leaves.arrays();
}
