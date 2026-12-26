// Star maps: the real stars for the physical sky, which `scene.setBackground` draws in place of the
// stars it scatters itself. `assets.starMapFromData` makes one from a list of stars. This file loads
// with the first map, so a page without one never downloads it.
//
// The sky is a cube around the camera that turns with the stars. Each face has a grid of cells, and
// a cell holds one star at most: its place in the cell, its magnitude and its color. A pixel of the
// sky then finds its star with one read of one cell. A star that shines over the side of its cell
// would be cut there, so the map keeps each star in the middle half of a cell, which moves it by a
// third of a degree at most. A star whose cell is taken goes to a free cell beside it, or adds its
// light to the star that is there. The glow between the stars, such as the Milky Way's, takes six more
// layers with the light itself, which the sky reads smoothly.
import type { Texture } from './textures';

/** The cells along each side of a face of the cube. */
const CELLS = 128;
/** The faces of the cube, each a layer of the map: +X, -X, +Y, -Y, +Z, -Z. */
const FACES = 6;
/** The numbers for each star in the list. */
const STRIDE = 4;
/** The part of a cell that a star keeps to, on each axis. */
const [LEAST, MOST] = [0.25, 0.75] as const;
/** The magnitude that the lowest texel value stands for, and the magnitudes that the values cover. */
const [BRIGHTEST, MAGNITUDES] = [-2, 8.5] as const;
/** The color temperature, in millionths of a kelvin's reciprocal, that the highest value stands for. */
const WARMEST = 510;
const DEGREE = Math.PI / 180;

/**
 * A picture of the whole sky without its stars, for `assets.starMapFromData`: the glow between them,
 * such as the Milky Way's. It is a plate carrée: the right ascension runs from right to left with 0
 * in the middle, and the sky's north pole is at the top. An `ImageData` has this form.
 *
 * @category api/assets
 */
export interface StarGlow {
	/** The pixels across the picture. */
	width: number;
	/** The rows of the picture. */
	height: number;
	/** The pixels from the top left, four bytes each: red, green and blue as sRGB, and one unused. */
	data: ArrayLike<number>;
}

/**
 * The options of `assets.starMapFromData`.
 *
 * @category api/assets
 */
export interface StarMapOptions {
	/** The glow between the stars. The default is none. */
	glow?: StarGlow;
}

/** A star map's texels, for a 3D texture whose layers are the faces, and then those of the glow. */
export interface StarCells {
	width: number;
	height: number;
	depth: number;
	texels: Uint8Array;
	/** The stars in the list that the map can hold. */
	count: number;
}

/**
 * A map of the real stars, which `assets.starMapFromData` makes. Give it to
 * `scene.setBackground({ atmosphere: { starMap } })`.
 *
 * @category api/assets
 */
export class StarMap {
	/** @internal */
	constructor(
		/** @internal The map's 3D texture. */
		readonly texture: Texture,
		/** The stars that the map holds. */
		readonly count: number,
	) {}

	/** The GPU bytes of the map. */
	get bytes(): number {
		return this.texture.bytes;
	}

	/**
	 * Frees the map's GPU memory. A sky that draws the map scatters its own stars from the next
	 * frame on.
	 */
	destroy(): void {
		this.texture.destroy();
	}
}

const byte = (share: number) => Math.min(255, Math.max(0, Math.round(share * 255)));
const middle = (place: number) => Math.min(MOST, Math.max(LEAST, place));

/** The face, and the place on it in cells, of a unit direction, as the sky's shader finds them. */
function cubePlace(x: number, y: number, z: number): [face: number, u: number, v: number] {
	const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
	const cells = (share: number) => Math.min((share * 0.5 + 0.5) * CELLS, CELLS - 1e-6);
	if (ax >= ay && ax >= az) return [x < 0 ? 1 : 0, cells(y / ax), cells(z / ax)];
	if (ay >= az) return [y < 0 ? 3 : 2, cells(x / ay), cells(z / ay)];
	return [z < 0 ? 5 : 4, cells(x / az), cells(y / az)];
}

/** Throws a `RangeError` whose message says what is wrong with the list. */
function fail(message: string): never {
	throw new RangeError(message);
}

/**
 * Works out the cells of `stars`: four numbers a star, its right ascension and declination in
 * degrees, its magnitude and its color temperature in kelvins.
 */
export function starCells(stars: ArrayLike<number>, glow?: StarGlow): StarCells {
	const length = stars?.length;
	if (!length || length % STRIDE !== 0)
		fail(`${length} numbers for the stars: give ${STRIDE} for each star, and at least one star`);
	const order: number[] = [];
	for (let at = 0; at < length; at += STRIDE) {
		for (let k = 0; k < STRIDE; k++)
			if (!Number.isFinite(stars[at + k])) fail(`${stars[at + k]} at number ${at + k}`);
		if (!((stars[at + 3] as number) > 0))
			fail(`a color temperature of ${stars[at + 3]} at number ${at + 3}: give kelvins above 0`);
		if ((stars[at + 2] as number) <= BRIGHTEST + MAGNITUDES) order.push(at);
	}
	// The brightest stars take their cells first, so only faint ones move aside.
	order.sort((a, b) => (stars[a + 2] as number) - (stars[b + 2] as number));
	const layer = CELLS * CELLS * 4;
	const depth = glow ? 2 * FACES : FACES;
	const texels = new Uint8Array(layer * depth);
	if (glow) writeGlow(glow, texels.subarray(layer * FACES));
	/** The light in each cell, with the light of a star of magnitude 0 as 1. */
	const light = new Float32Array(CELLS * CELLS * FACES);
	for (const at of order) {
		const rightAscension = (stars[at] as number) * DEGREE;
		const declination = (stars[at + 1] as number) * DEGREE;
		const across = Math.cos(declination);
		const [face, u, v] = cubePlace(
			across * Math.cos(rightAscension),
			across * Math.sin(rightAscension),
			Math.sin(declination),
		);
		const home = cellOf(face, Math.floor(u), Math.floor(v));
		let cell = home;
		let place: [number, number] = [middle(u % 1), middle(v % 1)];
		if (light[home] !== 0) {
			// The nearest free cell on the same face, by how far the star has to move.
			let nearest = Number.POSITIVE_INFINITY;
			for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 1; j++)
				for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 1; i++) {
					if (i < 0 || j < 0 || i >= CELLS || j >= CELLS) continue;
					const near = cellOf(face, i, j);
					if (light[near] !== 0) continue;
					const there: [number, number] = [middle(u - i), middle(v - j)];
					const moved = Math.hypot(i + there[0] - u, j + there[1] - v);
					if (moved >= nearest) continue;
					[nearest, cell, place] = [moved, near, there];
				}
		}
		const texel = cell * 4;
		if (light[cell] === 0) {
			texels[texel] = byte(place[0]);
			texels[texel + 1] = byte(place[1]);
			texels[texel + 3] = byte(1e6 / (stars[at + 3] as number) / WARMEST);
		}
		light[cell] = (light[cell] as number) + 10 ** (-0.4 * (stars[at + 2] as number));
		const magnitude = -2.5 * Math.log10(light[cell] as number);
		// A value of 0 marks a cell with no star.
		texels[texel + 2] = Math.max(1, byte((magnitude - BRIGHTEST) / MAGNITUDES));
	}
	return { width: CELLS, height: CELLS, depth, texels, count: order.length };
}

/** The direction of the place `u`, `v` on a face, from -1 to 1 each: the inverse of `cubePlace`. */
function cubeDirection(face: number, u: number, v: number): [x: number, y: number, z: number] {
	const side = face % 2 ? -1 : 1;
	if (face < 2) return [side, u, v];
	return face < 4 ? [u, side, v] : [u, v, side];
}

/**
 * Writes the light of `glow` into the faces of a cube, as its square root, which keeps the steps
 * between dark values small. The outer texels lie on the sides of a face, so two faces hold the same
 * light where they meet, and no seam shows.
 */
function writeGlow({ width, height, data }: StarGlow, texels: Uint8Array): void {
	if (!(width > 0 && height > 0) || data?.length !== width * height * 4)
		fail(
			`a glow of ${width} x ${height} pixels with ${data?.length} values: give 4 for each pixel`,
		);
	const light = Float32Array.from({ length: 256 }, (_, value) => {
		const share = value / 255;
		return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
	});
	const at = (x: number, y: number, channel: number) =>
		light[data[(y * width + ((x + width) % width)) * 4 + channel] as number] as number;
	let texel = 0;
	for (let face = 0; face < FACES; face++)
		for (let j = 0; j < CELLS; j++)
			for (let i = 0; i < CELLS; i++, texel += 4) {
				const [x, y, z] = cubeDirection(face, (2 * i) / (CELLS - 1) - 1, (2 * j) / (CELLS - 1) - 1);
				const across = (0.5 - Math.atan2(y, x) / (2 * Math.PI)) * width - 0.5;
				const down = (0.5 - Math.atan2(z, Math.hypot(x, y)) / Math.PI) * height - 0.5;
				const [left, up] = [Math.floor(across), Math.floor(down)];
				const [top, low] = [Math.max(0, up), Math.min(height - 1, up + 1)];
				const [right, under] = [across - left, down - up];
				for (let channel = 0; channel < 3; channel++) {
					const above = at(left, top, channel) * (1 - right) + at(left + 1, top, channel) * right;
					const below = at(left, low, channel) * (1 - right) + at(left + 1, low, channel) * right;
					texels[texel + channel] = byte(Math.sqrt(above * (1 - under) + below * under));
				}
			}
}

/** The number of the cell in column `i` and row `j` of a face. */
function cellOf(face: number, i: number, j: number): number {
	return i + CELLS * (j + CELLS * face);
}
