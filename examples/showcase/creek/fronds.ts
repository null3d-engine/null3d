// The garden's leafy ground plants, built leaf by leaf: ferns, whose arching fronds carry pairs of
// leaflets, and hostas, whose ribbed leaves bow over on their stalks. Each kind comes in a few shapes,
// so no two neighbours look alike. Each vertex carries its color: deep green at the foot, more yellow
// toward the light, and brown at the tips of the older leaves.
import type { MeshArrays } from '@null3d/engine';
import { random } from '../../lib/procedural';

type Vec = readonly [number, number, number];

/** The shapes that each kind of leafy plant comes in. */
export const LEAFY_SHAPES = 3;
/**
 * How far each simpler level strays from the full plant, in meters, which sets how far away the
 * engine draws it.
 */
export const LEAFY_ERRORS = [0.014, 0.028] as const;
/** A plant's level of detail: the full plant, then two simpler ones. */
export type LeafyLevel = 0 | 1 | 2;

/** Linear colors of the leaves: in the plant's heart, in the light, and where a leaf has withered. */
const LEAF = {
	fern: { deep: [0.026, 0.044, 0.01], fresh: [0.088, 0.112, 0.022], dry: [0.15, 0.075, 0.026] },
	hosta: { deep: [0.02, 0.04, 0.012], fresh: [0.066, 0.096, 0.02], dry: [0.16, 0.1, 0.034] },
} as const;

/** Points a plant's triangles are gathered in, with a normal and a color for each vertex. */
class Leaves {
	private readonly positions: number[] = [];
	private readonly normals: number[] = [];
	private readonly colors: number[] = [];
	private readonly indices: number[] = [];

	/** Adds a vertex and gives its index. */
	add(at: Vec, normal: Vec, color: Vec): number {
		this.positions.push(...at);
		// A leaf is lit from the sky it lies open to, so its normal leans up from its own face.
		const [x, y, z] = [normal[0], normal[1] + 0.35, normal[2]];
		const size = Math.hypot(x, y, z) || 1;
		this.normals.push(x / size, y / size, z / size);
		this.colors.push(...color);
		return this.positions.length / 3 - 1;
	}

	/** Adds a triangle. */
	face(a: number, b: number, c: number): void {
		this.indices.push(a, b, c);
	}

	/** The mesh, whose texture coordinates are all zero, since the vertices carry the colors. */
	arrays(): MeshArrays {
		return {
			positions: new Float32Array(this.positions),
			normals: new Float32Array(this.normals),
			colors: new Float32Array(this.colors),
			uvs: new Float32Array((this.positions.length / 3) * 2),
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
				const tone = mix(
					LEAF.hosta.deep,
					LEAF.hosta.fresh,
					lit * (0.35 + 0.65 * t) * (c % 2 === 0 ? 1 : 0.72),
				);
				const dried = Math.min(1, Math.max(0, wilt * (1.7 * t - 0.75 + 0.6 * Math.abs(u))));
				row.push(
					leaves.add(
						[
							at[0] + side[0] * half * u + up[0] * lift,
							at[1] + up[1] * lift,
							at[2] + side[2] * half * u + up[2] * lift,
						],
						[up[0] - side[0] * u * 0.35, up[1], up[2] - side[2] * u * 0.35],
						mix(tone, LEAF.hosta.dry, dried),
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
