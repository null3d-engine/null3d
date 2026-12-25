// Octahedral impostors: an object drawn from many directions into one texture atlas ahead of time,
// then shown far away as a card that faces the camera and shows the stored views nearest the
// camera's direction. The views cover the upper half of the sphere, from the horizon to straight
// up, folded onto one square: straight up lands on the square's middle and the horizon on its edge.
// The views stand on the grid's lines, which span the whole square, so the outer ring of cells
// looks along the horizon, where a far object is mostly seen from. A direction from below shows the
// level views beside it.
//
// The surface atlas stores each normal with the octahedral map, which folds the whole sphere onto
// one square, since a normal can face down. Its back pole lands on the square's corners, and a back
// direction with x or y at 0 lands on an edge.
//
// The atlas is drawn as a sprite batch's map: the cells are frames counted from the top left, along
// each row and then down, which is the order the engine's sprites use. `impostorFrame` gives the
// frame a direction shows, and `frameDirection` gives the direction a frame was drawn from, so a
// bake and a draw agree on every cell.

/**
 * A direction, three numbers. It need not have length 1: this module makes it unit length.
 *
 * @category api/impostors
 */
export type Direction = readonly [number, number, number];

/**
 * Two octahedral coordinates, each from -1 to 1.
 *
 * @category api/impostors
 */
export type OctahedralUv = [number, number];

/**
 * The cells of an impostor atlas: `columns` across and `rows` down, as a sprite atlas.
 *
 * @category api/impostors
 */
export interface OctahedralAtlas {
	/** The frames across the atlas, from 1. */
	readonly columns: number;
	/** The frames down the atlas, from 1. */
	readonly rows: number;
}

/**
 * The squarest grid of cells that holds at least `views` views, as `{ columns, rows }`. The grid
 * can hold more cells than `views`, and every cell shows a direction. Give the result to a bake,
 * which draws a view in each cell, and to `createImpostors`, which shows them.
 *
 * @category api/impostors
 */
export function octahedralAtlas(views: number): OctahedralAtlas {
	if (!(Number.isInteger(views) && views >= 1))
		throw new RangeError(
			`octahedralAtlas() got ${views}; it takes a whole number of views from 1.`,
		);
	const columns = Math.ceil(Math.sqrt(views));
	const rows = Math.ceil(views / columns);
	return { columns, rows };
}

/**
 * The number of cells of an octahedral atlas: `columns` times `rows`. A bake draws a view in each
 * of them, because each shows a direction.
 *
 * @category api/impostors
 */
export function octahedralCells(atlas: OctahedralAtlas): number {
	return atlas.columns * atlas.rows;
}

/** The sign of a number, with 0 counted as positive, so the fold sends each back direction home. */
function signOf(n: number): number {
	return n < 0 ? -1 : 1;
}

/**
 * Folds the direction (x, y, z) onto the octahedron's two coordinates in `out`. The direction need
 * not have length 1.
 */
function encodeInto(x: number, y: number, z: number, out: OctahedralUv): OctahedralUv {
	const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
	if (sum === 0) {
		out[0] = 0;
		out[1] = 0;
		return out;
	}
	const px = x / sum;
	const py = y / sum;
	if (z >= 0) {
		out[0] = px;
		out[1] = py;
		return out;
	}
	out[0] = (1 - Math.abs(py)) * signOf(px);
	out[1] = (1 - Math.abs(px)) * signOf(py);
	return out;
}

/**
 * Folds a direction onto the octahedron's two coordinates, each from -1 to 1, as the surface atlas
 * stores a normal. The front half of the sphere, z from 0 up, fills the square's middle diamond, and
 * the back half fills its four corners, so the square holds every direction. The back pole,
 * (0, 0, -1), lands on the corner (1, 1).
 *
 * @category api/impostors
 */
export function encodeOctahedral(direction: Direction, out: OctahedralUv = [0, 0]): OctahedralUv {
	return encodeInto(direction[0], direction[1], direction[2], out);
}

/**
 * The unit direction that an octahedral coordinate pair names, the inverse of `encodeOctahedral`.
 * Encoding the result gives the pair again, except on the square's outer edges, where the fold
 * makes two points name one direction.
 *
 * @category api/impostors
 */
export function decodeOctahedral(
	uv: OctahedralUv,
	out: [number, number, number] = [0, 0, 0],
): Direction {
	const u = uv[0];
	const v = uv[1];
	const z = 1 - Math.abs(u) - Math.abs(v);
	let x: number;
	let y: number;
	if (z >= 0) {
		x = u;
		y = v;
	} else {
		x = (1 - Math.abs(v)) * signOf(u);
		y = (1 - Math.abs(u)) * signOf(v);
	}
	const length = Math.hypot(x, y, z) || 1;
	out[0] = x / length;
	out[1] = y / length;
	out[2] = z / length;
	return out;
}

/**
 * The place of a direction on the views' square, each coordinate from -1 to 1: straight up on the
 * middle and the horizon on the edge. A direction below the horizon takes its level direction's
 * place. The direction need not have length 1.
 */
function viewPlaceInto(x: number, y: number, z: number, out: OctahedralUv): OctahedralUv {
	const sum = Math.abs(x) + Math.max(y, 0) + Math.abs(z);
	if (sum === 0) {
		out[0] = 0;
		out[1] = 0;
		return out;
	}
	const across = x / sum;
	const along = z / sum;
	out[0] = across + along;
	out[1] = across - along;
	return out;
}

/**
 * The place on the views' square of grid line `index` of `count`: the lines span the whole square.
 * A lone line stands at `lone`, on the square's edge, so its views look along the horizon.
 */
function gridPlace(index: number, count: number, lone: number): number {
	return count > 1 ? (index / (count - 1)) * 2 - 1 : lone;
}

/**
 * @internal The object's half height and half width as shares of its picture's half height, from the
 * card's half width as such a share. A bake's picture is as tall as the sphere that holds the
 * bounds, so the width gives the height, and the bounds' half diagonal stands for a round crown's
 * width by its mean side. A card fits the heights of its views with the two.
 */
export function heightFit(reach: number): readonly [number, number] {
	return [Math.sqrt(Math.max(1 - reach * reach, 0)), reach * Math.SQRT1_2];
}

/** The grid line of `count` nearest the place `at` on the views' square. */
function gridIndex(at: number, count: number): number {
	return Math.min(count - 1, Math.max(0, Math.round((at * 0.5 + 0.5) * (count - 1))));
}

/**
 * The cell of an atlas that shows the view nearest `direction`, as a frame counted from the atlas's
 * top left, along each row and then down. A view was drawn from the direction a cell names, so a
 * bake that walks `frameDirection` over every frame and this agree on every cell. A direction from
 * below the horizon shows the level view beside it, and one of length 0 the view from straight up.
 *
 * @category api/impostors
 */
export function impostorFrame(direction: Direction, atlas: OctahedralAtlas): number {
	return frameOf(direction[0], direction[1], direction[2], atlas.columns, atlas.rows);
}

/** The places that `frameOf` folds each direction into, kept so that a call allocates nothing. */
const folded: OctahedralUv = [0, 0];

/**
 * @internal The frame of a grid of `columns` by `rows` cells that shows the view nearest the
 * direction (x, y, z), as `impostorFrame` gives it. The direction need not have length 1.
 */
export function frameOf(x: number, y: number, z: number, columns: number, rows: number): number {
	viewPlaceInto(x, y, z, folded);
	return gridIndex(folded[1], rows) * columns + gridIndex(folded[0], columns);
}

/**
 * The direction that the view of a cell was drawn from, as a unit direction: the cell's place on
 * the grid's lines across the views' square. The outer cells look along the horizon, and an odd
 * grid's middle cell looks straight down from above. A lone column stands on the square's right
 * edge and a lone row on its top edge, so their views look along the horizon too, and a grid of one
 * cell holds the view from the front, from +z. `impostorFrame` of the result gives `frame` again.
 *
 * @category api/impostors
 */
export function frameDirection(
	frame: number,
	atlas: OctahedralAtlas,
	out: [number, number, number] = [0, 0, 0],
): Direction {
	const cells = octahedralCells(atlas);
	if (!(Number.isInteger(frame) && frame >= 0 && frame < cells))
		throw new RangeError(`frameDirection() got ${frame}; it takes a frame from 0 to ${cells - 1}.`);
	const u = gridPlace(frame % atlas.columns, atlas.columns, 1);
	const v = gridPlace(Math.floor(frame / atlas.columns), atlas.rows, -1);
	const x = (u + v) / 2;
	const z = (u - v) / 2;
	const y = 1 - Math.abs(x) - Math.abs(z);
	const length = Math.hypot(x, y, z);
	out[0] = x / length;
	out[1] = y / length;
	out[2] = z / length;
	return out;
}

/**
 * The view of a list of directions that faces the camera most: the one whose direction has the
 * largest dot product with `direction`. Use it when a bake holds views that are not an octahedral
 * grid, such as 12 views a tool picked. It returns -1 for an empty list.
 *
 * @category api/impostors
 */
export function nearestFrame(direction: Direction, directions: readonly Direction[]): number {
	const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
	const x = direction[0] / length;
	const y = direction[1] / length;
	const z = direction[2] / length;
	let best = -1;
	let bestDot = -Infinity;
	for (let k = 0; k < directions.length; k++) {
		const view = directions[k] as Direction;
		const dot = x * view[0] + y * view[1] + z * view[2];
		if (dot > bestDot) {
			bestDot = dot;
			best = k;
		}
	}
	return best;
}
