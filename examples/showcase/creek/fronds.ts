// The garden's leafy ground plants, built leaf by leaf: ferns, whose arching fronds carry pairs of
// leaflets, hostas, whose ribbed leaves bow over on their stalks, low shrubs and tufts of low grass.
// Each kind comes in a few shapes, so no two neighbours look alike. Each vertex carries its color: deep green at the foot, more yellow
// toward the light, and brown at the tips of the older leaves.
import type { MeshArrays } from '@null3d/engine';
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

/** The blades of a tuft of low grass and the steps along each, at the full level and the simple one. */
const TUFT = [
	{ blades: 17, steps: 3, width: 0.013 },
	{ blades: 6, steps: 1, width: 0.038 },
] as const;
/** Linear colors of the low grass: at its foot, fresh, and gone to straw. */
const LOW_GRASS = {
	deep: [0.026, 0.04, 0.01],
	fresh: [0.085, 0.13, 0.028],
	dry: [0.2, 0.15, 0.06],
} as const;

/** One tuft of low grass, at a height of about one: blades that fan out and bow over at their ends. */
export function grassTuft(shape: number, level: 0 | 1 = 0): MeshArrays {
	const next = random(6100 + shape);
	const { blades, steps, width } = TUFT[level];
	const leaves = new Leaves();
	for (let b = 0; b < blades; b++) {
		const heading = b * 2.39996 + 0.7 * next();
		const lean = next();
		const length = 0.75 + 0.45 * next();
		const line = arch(heading, length, 1.5 - 0.45 * lean, 0.7 - 1.3 * lean, 3);
		const side: Vec = [-Math.sin(heading), 0, Math.cos(heading)];
		const ripe = mix(LOW_GRASS.fresh, LOW_GRASS.dry, next() ** 2);
		const foot: Vec = [Math.cos(heading) * 0.12 * lean, 0, Math.sin(heading) * 0.12 * lean];
		let [left, right] = [-1, -1];
		for (let k = 0; k <= steps; k++) {
			const t = k / steps;
			const { at, up } = line[Math.round(t * 3)] as (typeof line)[number];
			const color = mix(LOW_GRASS.deep, ripe, Math.min(1, 0.15 + t));
			const half = width * 2.6 * (1 - 0.85 * t);
			const point = (hand: number): number =>
				leaves.add(
					[at[0] + foot[0] + side[0] * half * hand, at[1], at[2] + foot[2] + side[2] * half * hand],
					up,
					color,
				);
			if (k === steps) {
				leaves.face(left, point(0), right);
				break;
			}
			const [l, r] = [point(-1), point(1)];
			if (k > 0) {
				leaves.face(left, l, right);
				leaves.face(right, l, r);
			}
			[left, right] = [l, r];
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
 * The errors of the low shrub's lower levels, in meters: the first draws each leaf as one flat piece, and
 * the others hold fewer leaves.
 */
export const SHRUB_ERRORS = [0.005, ...LEAFY_ERRORS] as const;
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

/**
 * One shape of low shrub: clumps of overlapping leaves at uneven heights, each round a dark heart that
 * shows only as shade between the leaves. Its colors are shades of gray, which each copy's own color
 * tints.
 */
export function shrub(shape: number, level: LeafyLevel | 3 = 0): MeshArrays {
	const { leaves: count, long, wide, sides } = SHRUB[level];
	const { reach, height } = SHRUB_ROOM;
	const leaves = new Leaves();
	const place = random(7300 + shape);
	const gray = (value: number): Vec => [value, value, value];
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
			// Each leaf leans half along the clump's surface and half away from it, its own way round.
			const swing = (next() - 0.5) * 2.4;
			const [c, s] = [Math.cos(swing), Math.sin(swing)];
			const round: Vec = [-Math.sin(turn), 0, Math.cos(turn)];
			const down: Vec = [Math.cos(turn) * up, -flat, Math.sin(turn) * up];
			const lean = 0.25 + 0.55 * next();
			const along = [0, 1, 2].map(
				(a) => (down[a] as number) * c + (round[a] as number) * s + lean * (out[a] as number),
			) as unknown as Vec;
			const side = [0, 1, 2].map(
				(a) => (round[a] as number) * c - (down[a] as number) * s,
			) as unknown as Vec;
			const length = long * reach * (0.75 + 0.45 * next());
			const half = length * wide;
			const light =
				(0.24 + 0.62 * Math.max(0, up)) * (0.65 + 0.7 * next()) * (inner ? INNER.light : 1);
			const point = (t: number, w: number, lift: number): Vec => [
				root[0] + along[0] * t * length + side[0] * w * half + out[0] * lift,
				root[1] + along[1] * t * length + side[1] * w * half + out[1] * lift,
				root[2] + along[2] * t * length + side[2] * w * half + out[2] * lift,
			];
			// Some leaves are yellower and some bluer than the rest.
			const warm = 0.3 * (((k * 0.618034) % 1) - 0.5);
			const shade = (value: number): Vec => [value * (1 + warm), value, value * (1 - warm)];
			if (level > 1) {
				const tip = leaves.add(point(1, 0, 0), out, shade(light * 1.2));
				const left = leaves.add(point(0.42, -1, 0.1 * half), out, shade(light));
				const right = leaves.add(point(0.36, 1, 0.1 * half), out, shade(light * 0.8));
				leaves.face(left, right, tip);
				continue;
			}
			// Close by, the leaf wears its picture. Its halves fold up from the midrib and its tip bows
			// down, so each half takes the light its own way. Farther off one flat piece carries it.
			const cell: LeafCell = k % 3 === 0 ? 'worn' : 'shrub';
			const curl = (0.12 + 0.2 * Math.abs(swing)) * half;
			const rows = level === 0 ? LEAF_ROWS : [LEAF_ROWS[0], LEAF_ROWS[2]];
			const across = level === 0 ? [-1, 0, 1] : [-1, 1];
			const grid = rows.map(([t, tone]) =>
				across.map((w) => {
					const open = [0, 1, 2].map(
						(a) => (out[a] as number) - (level === 0 ? 0.45 : 0.2) * w * (side[a] as number),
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
