// The leaves' own shapes: a blade one unit long, cut along its outline, bent along its middle rib,
// pleated between its ribs and curled up at its edges, so that a leaf at rest stands clear of the
// ground and throws a small shadow. A blade of triangles needs no alpha test, so its edge stays sharp
// from close by and costs one plain draw.
//
// An outline is data. The far shapes, the texture coordinates and the ribs all follow from it.
import type { MeshArrays } from '@null3d/engine';

/** A point of an outline or its middle rib, in any unit of length. */
type Place = readonly [across: number, along: number];

/**
 * The outline of a leaf's blade, in any unit of length. A blade is as long as its `size`, whatever
 * the outline's numbers are.
 *
 * @category api/particles
 */
export interface LeafOutline {
	/**
	 * One side of the blade from its tip to its stem, at least four points. Each holds the distance
	 * from the middle rib and the place along it, which grows toward the tip. The first and the last
	 * one lie on the rib. The blade's other side is the same. There has to be a place on the rib from
	 * which a straight line to each point stays inside the outline.
	 */
	readonly side: readonly (readonly [across: number, along: number])[];
	/** The points of `side` that a side rib runs to, at most two. The default is none. */
	readonly ribs?: readonly number[];
	/** The place along the middle rib where the side ribs and the stem start. The default is its end. */
	readonly joint?: number;
}

/**
 * The shape of a leaf. `'maple'` has pointed lobes, `'oak'` round ones, and `'chestnut'` a long blade
 * with teeth. `'willow'` is narrow, as an olive's leaf is, and `'oval'` smooth, as a beech's. An
 * outline of the page's own makes any other.
 *
 * @category api/particles
 */
export type LeafShape = 'maple' | 'oval' | 'willow' | 'oak' | 'chestnut' | LeafOutline;

const OUTLINES: Record<Exclude<LeafShape, LeafOutline>, LeafOutline> = {
	maple: {
		side: [
			[0, 1],
			[0.05, 0.87],
			[0.13, 0.79],
			[0.125, 0.7],
			[0.2, 0.61],
			[0.17, 0.5],
			[0.16, 0.38],
			[0.19, 0.29],
			[0.31, 0.36],
			[0.42, 0.42],
			[0.46, 0.38],
			[0.6, 0.45],
			[0.64, 0.41],
			[0.79, 0.45],
			[0.69, 0.39],
			[0.71, 0.31],
			[0.57, 0.23],
			[0.47, 0.13],
			[0.4, 0.07],
			[0.52, 0.03],
			[0.61, -0.06],
			[0.72, -0.12],
			[0.55, -0.19],
			[0.42, -0.31],
			[0.22, -0.34],
			[0.08, -0.29],
			[0, -0.21],
		],
		ribs: [13, 21],
		joint: -0.17,
	},
	oval: {
		side: [
			[0, 1],
			[0.09, 0.85],
			[0.17, 0.7],
			[0.24, 0.54],
			[0.29, 0.39],
			[0.33, 0.23],
			[0.35, 0.07],
			[0.35, -0.1],
			[0.33, -0.3],
			[0.28, -0.49],
			[0.19, -0.68],
			[0.1, -0.84],
			[0, -0.93],
		],
	},
	willow: {
		side: [
			[0, 1],
			[0.05, 0.82],
			[0.1, 0.6],
			[0.14, 0.37],
			[0.165, 0.12],
			[0.17, -0.13],
			[0.155, -0.38],
			[0.12, -0.62],
			[0.06, -0.85],
			[0, -1],
		],
	},
	oak: {
		side: [
			[0, 1],
			[0.09, 0.99],
			[0.16, 0.93],
			[0.185, 0.83],
			[0.17, 0.71],
			[0.27, 0.77],
			[0.35, 0.73],
			[0.39, 0.63],
			[0.34, 0.5],
			[0.24, 0.34],
			[0.36, 0.36],
			[0.45, 0.28],
			[0.46, 0.17],
			[0.36, 0.08],
			[0.21, 0.01],
			[0.34, -0.06],
			[0.4, -0.17],
			[0.36, -0.28],
			[0.24, -0.32],
			[0.14, -0.4],
			[0.17, -0.5],
			[0.16, -0.6],
			[0.1, -0.68],
			[0.05, -0.84],
			[0, -0.95],
		],
	},
	chestnut: {
		side: [
			[0, 1],
			[0.05, 0.86],
			[0.13, 0.79],
			[0.12, 0.7],
			[0.21, 0.61],
			[0.19, 0.51],
			[0.28, 0.4],
			[0.25, 0.29],
			[0.32, 0.16],
			[0.28, 0.05],
			[0.34, -0.1],
			[0.29, -0.2],
			[0.33, -0.36],
			[0.26, -0.45],
			[0.27, -0.6],
			[0.18, -0.68],
			[0.15, -0.82],
			[0.06, -0.9],
			[0, -0.97],
		],
	},
};

/**
 * How the driest leaf leaves its flat plane, as shares of its length. The other leaves draw at a
 * share of that height. Its edges curl up, it folds along its middle rib, and it is pleated, so that
 * the blade rises between two ribs. The rib bends up toward the tip, and less toward the stem.
 */
const CURL = 0.13;
const FOLD = 0.1;
const PLEAT = 0.3;
const BEND = [0.11, 0.05] as const;
/** How much one side waves against the other, how far the tip swings to one side, and how much wider
 * the one side is, so that no two sides of a leaf look alike. */
const WAVE = 0.05;
const SWING = 0.16;
const WIDER = 0.07;
/** The stem's length and half its width. */
const STEM = 0.28;
const STEM_WIDTH = 0.011;
/**
 * The light that the blade's color keeps at its middle and halfway to its edge, between the ribs, and
 * that a blade with no point at its middle keeps.
 */
const MIDDLE_SHADE = 0.8;
const HALFWAY_SHADE = 0.92;
const FAR_SHADE = (MIDDLE_SHADE + 2) / 3;
/** How far out the points between the middle and the edge lie, as a share of the way. */
const RING = 0.55;
/** The points of one side at each level of detail after the finest, with the tip and the stem. */
const SIDES = [9, 4, 3] as const;

/**
 * How far each simpler level strays from the finest one, as a share of the leaf's length. The finest
 * holds the teeth of the edge and the bend of the blade, the next one the lobes alone. A leaf of six
 * centimeters takes the levels from about two and a half, five and fourteen meters away on a common
 * screen.
 */
export const LEVEL_ERRORS = [0.03, 0.064, 0.16] as const;
/**
 * The same from the shape with the lobes on, for the leaves in the air, which show their outline
 * against the sky, and for the shadows, whose outline the light draws on the ground. A leaf of six
 * centimeters keeps its lobes in the air to about twelve meters away, and in a shadow map while the
 * map's texels can show them.
 */
export const CLEAR_ERRORS = [0.15, 0.2] as const;

/** An outline that is one unit long, with its middle at the start of both axes. */
function blade(shape: LeafShape): {
	side: Place[];
	ribs: readonly number[];
	joint: number;
	square: number;
} {
	const { side, ribs = [], joint } = typeof shape === 'string' ? OUTLINES[shape] : shape;
	const along = side.map(([, z]) => z);
	const [low, high] = [Math.min(...along), Math.max(...along)];
	const length = high - low;
	const middle = (low + high) / 2;
	const place = (at: number) => (at - middle) / length;
	return {
		side: side.map(([x, z]) => [x / length, place(z)]),
		ribs,
		joint: place(joint ?? (along[along.length - 1] as number)),
		square: Math.max(1, ...side.map(([x]) => (2 * x) / length)),
	};
}

/** Twice the area of a triangle, above 0 for corners that run clockwise as seen from above. */
const area = ([ax, az]: Place, [bx, bz]: Place, [cx, cz]: Place) =>
	(bx - ax) * (az - cz) - (cx - ax) * (az - bz);

/** The area that one side covers, from the rib outward. */
const covers = (side: readonly Place[]) =>
	side.slice(1).reduce((sum, [x, z], k) => {
		const [fromX, fromZ] = side[k] as Place;
		return sum + ((x + fromX) / 2) * (fromZ - z);
	}, 0);

/**
 * A side with `count` points: those that shape it the most. A `whole` one gives up the notches
 * between its lobes first. Its width then changes as much as it takes to cover the same area, so that
 * leaves far away look as dense as near ones.
 */
function simpler(side: readonly Place[], count: number, whole: boolean): Place[] {
	const left = [...side];
	const weight = (k: number) => {
		const bulge = area(left[k - 1] as Place, left[k] as Place, left[k + 1] as Place);
		return whole ? bulge : Math.abs(bulge);
	};
	while (left.length > count) {
		let least = 1;
		for (let k = 2; k < left.length - 1; k++) if (weight(k) < weight(least)) least = k;
		left.splice(least, 1);
	}
	const wider = covers(side) / covers(left);
	return left.map(([x, z]) => [x * wider, z]);
}

/** How many places along the rib a blade tries for its heart, and the view of an edge that is good
 * enough, as a share of the blade's length. */
const TRIES = 64;
const CLEAR_VIEW = 0.03;

/**
 * The heart of a blade: the place on the rib that the triangles of the blade spread from. It is the
 * closest one to the middle that sees the whole outline well, or else the one that sees it best.
 * `sees` is above 0 when a straight line from there to each point stays inside the outline.
 */
function heartOf(side: readonly Place[]): { heart: number; sees: number } {
	let best = { heart: 0, sees: Number.NEGATIVE_INFINITY };
	for (let k = 0; k < TRIES - 1; k++) {
		// From the middle outward, to both sides in turn.
		const heart = ((k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2)) / TRIES;
		let sees = Number.POSITIVE_INFINITY;
		for (let n = 1; n < side.length; n++) {
			const [from, to] = [side[n - 1], side[n]] as [Place, Place];
			const edge = Math.hypot(to[0] - from[0], to[1] - from[1]);
			sees = Math.min(sees, area([0, heart], from, to) / edge);
		}
		if (sees > best.sees) best = { heart, sees };
		if (sees > CLEAR_VIEW) break;
	}
	return best;
}

/** Whether an outline of the page's own is one that a blade can be made from. */
export function seesOutline(outline: LeafOutline): boolean {
	const { side, ribs = [], joint = 0 } = outline;
	const [tip, stem] = [side?.[0], side?.[side.length - 1]];
	return (
		side?.length >= 4 &&
		side.every((point) => point.length === 2 && point.every(Number.isFinite)) &&
		tip?.[0] === 0 &&
		stem?.[0] === 0 &&
		tip[1] > stem[1] &&
		Number.isFinite(joint) &&
		ribs.length <= 2 &&
		ribs.every((point) => side[point] !== undefined) &&
		heartOf(blade(outline).side).sees > 0
	);
}

/** The distance of a place from the closest of the lines from `joint` to each end. */
function fromRibs([x, z]: Place, joint: number, ends: readonly Place[]): number {
	let least = Math.abs(x);
	for (const [endX, endZ] of ends) {
		const [along, across] = [endZ - joint, endX];
		const share = (across * x + along * (z - joint)) / (across * across + along * along);
		const at = Math.min(1, Math.max(0, share));
		least = Math.min(least, Math.hypot(x - at * across, z - joint - at * along));
	}
	return least;
}

/**
 * The texture coordinates of a place on the flat blade: across it, and from its tip down. They cover
 * a square of the side `square` that starts at the tip and holds the whole blade.
 */
const uvAt = ([x, z]: Place, square: number): [u: number, v: number] => [
	0.5 + x / square,
	(0.5 - z) / square,
];

/**
 * What the leaf's shader needs to know of a shape, in texture coordinates: how far down the ribs
 * meet, the ends of the two beside the middle one, each across from the middle and down from the tip,
 * and the distance from a rib that is halfway to the next one or to the edge.
 */
export function leafRibs(shape: LeafShape): {
	joint: number;
	lobes: [number, number, number, number];
	halfway: number;
} {
	const { side, ribs, joint, square } = blade(shape);
	const lobes: [number, number, number, number] = [0, 0, 0, 0];
	for (const [k, point] of ribs.entries()) {
		const [u, v] = uvAt(side[point] as Place, square);
		lobes[2 * k] = u - 0.5;
		lobes[2 * k + 1] = v;
	}
	const widest = Math.max(...side.map(([x]) => x));
	return {
		joint: uvAt([0, joint], square)[1],
		lobes,
		halfway: Math.min(0.14, 0.6 * widest) / square,
	};
}

/** How far the edges of a shape's driest leaf reach over its middle, as a share of its length. */
export function leafArch(shape: LeafShape): number {
	const positions = leafMesh(shape, 0).positions as Float32Array;
	let most = 0;
	for (let k = 1; k < positions.length; k += 3) most = Math.max(most, positions[k] as number);
	return most;
}

/** The triangles of a leaf's shape at a level of detail, where 0 is the finest. */
export function leafMesh(shape: LeafShape, level: 0 | 1 | 2 | 3): MeshArrays {
	const { side: finest, ribs, joint, square } = blade(shape);
	const side = level === 0 ? finest : simpler(finest, SIDES[level - 1] as number, level > 1);
	const ends = ribs.map((k) => finest[k] as Place);
	const last = side.length - 1;
	const { heart } = heartOf(side);
	/** The points on the flat blade, with the shade of each, and the triangles between them. */
	const flat: Place[] = [];
	const shades: number[] = [];
	const indices: number[] = [];
	const add = (place: Place, shade: number) => {
		shades.push(shade);
		return flat.push(place) - 1;
	};
	/** Adds the points of one side and of its mirror. Those on the rib belong to both. */
	const both = (places: readonly Place[], shade: number): [number[], number[]] => {
		const right = places.map((place) => add(place, shade));
		const left = places.map(([x, z], k) => (x === 0 ? (right[k] as number) : add([-x, z], shade)));
		return [right, left];
	};
	/** Adds a triangle whose corners run clockwise on the right side, as seen from above. */
	const face = (left: boolean, a: number, b: number, c: number) =>
		left ? indices.push(a, c, b) : indices.push(a, b, c);

	const edges = both(side, level === 3 ? FAR_SHADE : 1);
	if (level === 3)
		for (const [k, edge] of edges.entries()) face(k === 1, ...(edge as [number, number, number]));
	else {
		const middle = add([0, heart], MIDDLE_SHADE);
		// The finest blade has a ring of points between its middle and every second point of its edge.
		const picks = side.map((_, k) => k).filter((k) => level === 0 && (k % 2 === 0 || k === last));
		const ring = both(
			picks.map((k) => {
				const [x, z] = side[k] as Place;
				const near = side
					.slice(Math.max(0, k - 1), k + 2)
					.map(([x, z]) => Math.hypot(x, z - heart));
				const share = (RING * Math.min(...near)) / Math.hypot(x, z - heart);
				return [x * share, heart + (z - heart) * share];
			}),
			HALFWAY_SHADE,
		);
		for (const [s, edge] of edges.entries()) {
			const at = edge as number[];
			const inner = ring[s] as number[];
			const mirrored = s === 1;
			if (inner.length === 0)
				for (let k = 0; k < last; k++) face(mirrored, middle, at[k] as number, at[k + 1] as number);
			for (let n = 0; n + 1 < inner.length; n++) {
				const [from, to] = [picks[n] as number, picks[n + 1] as number];
				const [a, b] = [inner[n] as number, inner[n + 1] as number];
				face(mirrored, middle, a, b);
				face(mirrored, a, at[from] as number, at[from + 1] as number);
				face(mirrored, a, at[from + 1] as number, b);
				if (to > from + 1) face(mirrored, b, at[from + 1] as number, at[to] as number);
			}
		}
	}
	const stem = flat.length;
	if (level < 2) {
		add([-STEM_WIDTH, joint], MIDDLE_SHADE);
		add([STEM_WIDTH, joint], MIDDLE_SHADE);
		add([0.06, joint - STEM], MIDDLE_SHADE);
		indices.push(stem, stem + 1, stem + 2);
	}

	/** The height over the flat plane. The stem runs on level past the blade's end. */
	const heightAt = (x: number, z: number) => {
		const up = z - heart;
		const out = Math.min(1, 4 * (x * x + up * up));
		return (
			CURL * out ** 1.2 +
			FOLD * Math.abs(x) +
			PLEAT * fromRibs([Math.abs(x), z], joint, ends) * Math.min(1, out * 4) +
			(BEND[up > 0 ? 0 : 1] as number) * Math.min(1, 4 * up * up) +
			WAVE * Math.sin(11 * up) * x
		);
	};
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	for (const [k, [x, z]] of flat.entries()) {
		const swung = x * (1 + Math.sign(x) * WIDER) + SWING * z * Math.abs(z);
		positions.push(swung, heightAt(x, z), z);
		const step = 0.005;
		// The rib is a crease, so a point on it takes the slope of the blade's flat middle.
		const slopeX =
			Math.abs(x) < step ? 0 : (heightAt(x + step, z) - heightAt(x - step, z)) / (2 * step);
		const slopeZ = (heightAt(x, z + step) - heightAt(x, z - step)) / (2 * step);
		const length = Math.hypot(slopeX, 1, slopeZ);
		normals.push(-slopeX / length, 1 / length, -slopeZ / length);
		// The stem is as pale as the rib that it carries on, so it takes the place where they meet.
		uvs.push(...uvAt(k < stem ? [x, z] : [0, joint], square));
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		colors: new Float32Array(shades.flatMap((shade) => [shade, shade, shade])),
		uvs: new Float32Array(uvs),
		indices: new Uint16Array(indices),
		levels: false,
	};
}
