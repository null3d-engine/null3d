// The places that a roof keeps dry. A scene lists its roofs as flat rectangles, each with the height
// of its top, and everything below a roof is dry down to the ground. The four roofs nearest the
// middle of the 32 m square under the camera go to the shader, since the rain falls only near the
// camera, so a city of roofs costs a pixel no more than four do. A table made at the start holds the
// four roofs of each square of the ground, so a frame looks them up and never walks the list. The
// shader compares each roof's edges with the pixel's own place, so the dry ground has a sharp edge
// at any size.

/** A roof that keeps the rain off what is under it: a rectangle along the world's x and z axes. */
export interface Roof {
	/** The middle of the roof, in meters. */
	x: number;
	z: number;
	/** Its size along x and along z, in meters. */
	width: number;
	depth: number;
	/** The height of its top, in meters. Rain still falls above it. */
	top: number;
}

/** The roofs that the shader takes: each of its vectors has a place for one. */
const NEAREST = 4;

/** Four numbers, one for each of the nearest roofs. */
type Four = [number, number, number, number];

/** The nearest roofs, as a material's uniforms. */
export interface DryPlaces {
	/** The roofs' edges along x and along z, and the heights of their tops, in meters. */
	readonly uniforms: {
		readonly west: Four;
		readonly east: Four;
		readonly north: Four;
		readonly south: Four;
		readonly tops: Four;
	};
	/** Takes the roofs nearest the square that holds `eye`. True when that changed the uniforms. It allocates nothing. */
	follow(eye: ArrayLike<number>): boolean;
}

/** The side of a square of the table, in meters. */
const SQUARE = 32;
/** How far past the outermost roofs the table reaches, in meters. */
const MARGIN = 96;

/** A rectangle on the ground: its middle and its sides, in meters. */
type Rectangle = Pick<Roof, 'x' | 'z' | 'width' | 'depth'>;

/** The nearest rectangles of each square of the ground. */
export interface NearestTable {
	/** Four indexes for each square, nearest first, or -1 for a place without a rectangle. */
	readonly indexes: Int32Array;
	/** Where the four indexes of the square that holds a place start. */
	at(x: number, z: number): number;
}

/**
 * Makes the table of the four rectangles nearest the middle of each square of the ground. A place
 * past the table takes the square at its edge. The work runs once, and a lookup costs no loop.
 */
export function nearestTable(rectangles: readonly Rectangle[]): NearestTable {
	const reach = (at: 'x' | 'z', side: 'width' | 'depth', way: 1 | -1) => {
		let far = 0;
		for (const r of rectangles) far = Math.max(far, way * r[at] + r[side] / 2 + MARGIN);
		return way * far;
	};
	const [west, east] = [reach('x', 'width', -1), reach('x', 'width', 1)];
	const [north, south] = [reach('z', 'depth', -1), reach('z', 'depth', 1)];
	const across = Math.max(1, Math.ceil((east - west) / SQUARE));
	const along = Math.max(1, Math.ceil((south - north) / SQUARE));
	const indexes = new Int32Array(across * along * NEAREST).fill(-1);
	const away = (r: Rectangle, x: number, z: number) =>
		Math.hypot(
			Math.max(Math.abs(x - r.x) - r.width / 2, 0),
			Math.max(Math.abs(z - r.z) - r.depth / 2, 0),
		);
	for (let row = 0; row < along; row++)
		for (let column = 0; column < across; column++) {
			const [x, z] = [west + (column + 0.5) * SQUARE, north + (row + 0.5) * SQUARE];
			const near = rectangles
				.map((r, index) => ({ index, away: away(r, x, z) }))
				.sort((a, b) => a.away - b.away)
				.slice(0, NEAREST);
			indexes.set(
				near.map(({ index }) => index),
				(row * across + column) * NEAREST,
			);
		}
	const square = (value: number, count: number) =>
		Math.min(Math.max(Math.floor(value), 0), count - 1);
	return {
		indexes,
		at: (x, z) =>
			(square((z - north) / SQUARE, along) * across + square((x - west) / SQUARE, across)) *
			NEAREST,
	};
}

/** The top of a place without a roof: below every drop, so no drop is under it. */
const NO_ROOF = -1e9;

/** Keeps the four roofs nearest the middle of the camera's square in the uniforms of a material. */
export function createDryPlaces(roofs: readonly Roof[]): DryPlaces {
	const zeros = (): Four => [0, 0, 0, 0];
	const [west, east, north, south] = [zeros(), zeros(), zeros(), zeros()];
	const tops: Four = [NO_ROOF, NO_ROOF, NO_ROOF, NO_ROOF];
	const table = nearestTable(roofs);
	let square = -1;
	return {
		uniforms: { west, east, north, south, tops },
		follow(eye) {
			const now = table.at(eye[0] as number, eye[2] as number);
			if (now === square) return false;
			square = now;
			for (let k = 0; k < NEAREST; k++) {
				const index = table.indexes[now + k] as number;
				if (index < 0) continue;
				const roof = roofs[index] as Roof;
				west[k] = roof.x - roof.width / 2;
				east[k] = roof.x + roof.width / 2;
				north[k] = roof.z - roof.depth / 2;
				south[k] = roof.z + roof.depth / 2;
				tops[k] = roof.top;
			}
			return true;
		},
	};
}
