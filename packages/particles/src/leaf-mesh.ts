// The leaves' own shapes: a blade one unit long, cut along its outline, folded a little along its
// middle rib and curled up at its edges, so that a leaf at rest stands clear of the ground and
// throws a small shadow. A blade of triangles needs no alpha test, so its edge stays sharp from
// close by and costs one plain draw.
import type { MeshArrays } from '@null3d/engine';

/**
 * The shape of a leaf: `'maple'`, with seven pointed lobes, or `'oval'`, with one smooth blade, as
 * a beech or an elm has.
 *
 * @category api/particles
 */
export type LeafShape = 'maple' | 'oval';

/** A point of an outline: its angle from the tip in radians, and its distance from the middle. */
type Point = readonly [angle: number, reach: number];

/** One side of each outline from the tip to the stem, at each level of detail. */
const OUTLINES: Record<LeafShape, readonly (readonly Point[])[]> = {
	maple: [
		[
			[0, 1],
			[0.36, 0.44],
			[0.82, 0.88],
			[1.22, 0.42],
			[1.62, 0.66],
			[2, 0.36],
			[2.4, 0.42],
			[2.9, 0.24],
		],
		[
			[0, 0.94],
			[0.95, 0.72],
			[2.1, 0.5],
		],
		[
			[0, 0.9],
			[1.35, 0.62],
		],
	],
	oval: [
		[
			[0, 1],
			[0.3, 0.72],
			[0.75, 0.52],
			[1.4, 0.44],
			[2.2, 0.5],
			[2.8, 0.7],
		],
		[
			[0, 0.94],
			[1.2, 0.5],
		],
		[
			[0, 0.94],
			[1.35, 0.55],
		],
	],
};

/**
 * How high the edge of the driest leaf curls, how deep it folds along its rib and how much it waves,
 * and the stem's length and half its width. The other leaves draw at a share of that height.
 */
const CURL = 0.44;
const FOLD = 0.26;
const WAVE = 0.13;
const STEM = 0.5;
const STEM_WIDTH = 0.022;
/** The light that the blade's color keeps at its middle, between the ribs. */
const MIDDLE_SHADE = 0.8;
/** The light of a blade that has no point at its middle: the mean over the finer blades. */
const FAR_SHADE = (MIDDLE_SHADE + 2) / 3;

/**
 * How far each simpler level strays from the finest one, as a share of the leaf's length. A leaf of
 * six centimeters takes them from about five and about fourteen meters away on a common screen,
 * and at once in the shadow maps, whose texels show no more.
 */
export const LEVEL_ERRORS = [0.064, 0.16] as const;

/**
 * How far the last level's outline strays from the finest one, as a share of the leaf's length: the
 * depth of the cuts between the lobes. A shadow map draws the finest shape while its texels are
 * smaller than that.
 */
export const SHADOW_ERROR = 0.25;

/** The end of the blade at the stem, for the levels that have a point there. */
const TAILS: Record<LeafShape, readonly (number | undefined)[]> = {
	maple: [0.14, undefined, 0.4],
	oval: [0.94, 0.94, 0.94],
};

/** The height of the blade over its flat plane. */
const heightAt = (x: number, z: number) =>
	CURL * (x * x + z * z) ** 1.2 + FOLD * Math.abs(x) + WAVE * Math.sin(5 * z) * x;

/** The triangles of a leaf's shape at a level of detail, where 0 is the finest. */
export function leafMesh(shape: LeafShape, level: 0 | 1 | 2): MeshArrays {
	const side = OUTLINES[shape][level] as readonly Point[];
	const tail = TAILS[shape][level];
	// The outline runs from the tip down one side and up the other.
	const outline: Point[] = [
		...side,
		...(tail === undefined ? [] : [[Math.PI, tail] as const]),
		...side
			.slice(1)
			.reverse()
			.map(([angle, reach]): Point => [-angle, reach]),
	];
	const flat: [x: number, z: number][] = [
		[0, 0],
		...outline.map(([angle, reach]): [number, number] => [
			Math.sin(angle) * reach * (shape === 'oval' ? 0.8 : 1),
			Math.cos(angle) * reach,
		]),
	];
	const indices: number[] = [];
	const count = outline.length;
	// The farthest shape is two triangles that meet along the rib. The others fan out from the middle.
	if (level === 2) indices.push(1, 2, 3, 1, 3, 4);
	else for (let k = 0; k < count; k++) indices.push(0, 1 + k, 1 + ((k + 1) % count));
	if (level === 0) {
		const from = flat.length;
		const start = shape === 'maple' ? -0.1 : -0.9;
		flat.push([-STEM_WIDTH, start], [STEM_WIDTH, start], [0.1, start - STEM]);
		indices.push(from, from + 1, from + 2);
	}
	// A leaf of size 1 is one unit from its tip to the end of its blade.
	const [low, high] = flat
		.slice(1, 1 + count)
		.reduce(([a, b], [, z]) => [Math.min(a, z), Math.max(b, z)], [0, 0]);
	const scale = 1 / (high - low);
	const middle = (low + high) / 2;
	const positions: number[] = [];
	const normals: number[] = [];
	const colors: number[] = [];
	const rest = heightAt(0, 0);
	for (const [k, [x, z]] of flat.entries()) {
		positions.push(x * scale, (heightAt(x, z) - rest) * scale, (z - middle) * scale);
		const step = 0.01;
		// The rib is a crease, so a point on it takes the slope of the blade's flat middle.
		const slopeX =
			Math.abs(x) < step ? 0 : (heightAt(x + step, z) - heightAt(x - step, z)) / (2 * step);
		const slopeZ = (heightAt(x, z + step) - heightAt(x, z - step)) / (2 * step);
		const length = Math.hypot(slopeX, 1, slopeZ);
		normals.push(-slopeX / length, 1 / length, -slopeZ / length);
		const shade = level === 2 ? FAR_SHADE : k === 0 || k > count ? MIDDLE_SHADE : 1;
		colors.push(shade, shade, shade);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		colors: new Float32Array(colors),
		indices: new Uint16Array(indices),
		levels: false,
	};
}
