import { describe, expect, test } from 'bun:test';
import { bakeImpostorAtlas, fillEdge, type ImpostorBakePart, keepCover } from './bake';
import { frameDirection, impostorFrame, octahedralAtlas } from './octahedral';

/** A square from (-0.5, 0) to (0.5, 1) in the xy plane, facing +z, in two triangles. */
const SQUARE: ImpostorBakePart = {
	positions: [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	colors: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
	indices: [0, 1, 2, 0, 2, 3],
};

/** A one-cell atlas that looks from +z. */
const FRONT = { columns: 1, rows: 1 };
const BOUNDS = { min: [-0.5, 0, 0] as const, max: [0.5, 1, 0] as const };

describe('bakeImpostorAtlas', () => {
	test('draws the object into a cell, with its colour and coverage', () => {
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			parts: [SQUARE],
			...BOUNDS,
		});
		const middle = (2 * 4 + 2) * 4;
		// The colour is stored in sRGB, and the coverage fills the cell.
		expect(Array.from(bake.color.data.slice(middle, middle + 4))).toEqual([255, 0, 0, 255]);
		// The surface's red and green hold the octahedral code of +z, at the square's middle.
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([128, 128]);
		// The square lies on the plane through the view's middle, which the depth stores as one half.
		expect(bake.surface.data[middle + 2]).toBe(128);
	});

	test('stores the normal that the part gives, in the object frame, not the view frame', () => {
		// The part faces the +z view, but its own normals point along +x. A view-frame bake would
		// store +z; the object frame stores the part's own normal.
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			parts: [{ ...SQUARE, normals: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0] }],
			...BOUNDS,
		});
		const middle = (2 * 4 + 2) * 4;
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([255, 128]);
	});

	test('draws a back face of a double-sided part, with the mesh’s own normal', () => {
		const backwards: ImpostorBakePart = {
			...SQUARE,
			// The winding turns the other way, and the normals point away from the front view.
			indices: [0, 2, 1, 0, 3, 2],
			normals: [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1],
			doubleSided: true,
		};
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [backwards], ...BOUNDS });
		const middle = (2 * 4 + 2) * 4;
		expect(Array.from(bake.color.data.slice(middle, middle + 4))).toEqual([255, 0, 0, 255]);
		// The engine's materials keep the mesh's normal on both sides, so the card does too.
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([255, 255]);
	});

	test('draws nothing from the back of a one-sided part', () => {
		const backwards: ImpostorBakePart = { ...SQUARE, indices: [0, 2, 1, 0, 3, 2] };
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [backwards], ...BOUNDS });
		expect(bake.color.data.every((byte) => byte === 0)).toBe(true);
	});

	test('cuts a texel whose coverage falls under the part’s cutoff', () => {
		// A coverage map with four columns: the right half is clear.
		const data = new Uint8Array(4 * 1 * 4);
		for (let x = 0; x < 4; x++) data[x * 4 + 2] = x < 2 ? 255 : 0;
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			parts: [
				{
					...SQUARE,
					colors: undefined,
					uvs: [0, 0, 1, 0, 1, 1, 0, 1],
					color: { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) },
					coverage: { width: 4, height: 1, data },
					alphaCutoff: 0.5,
				},
			],
			...BOUNDS,
		});
		const at = (x: number, y: number) => (y * 4 + x) * 4;
		expect(bake.color.data[at(0, 2) + 3]).toBe(255);
		expect(bake.color.data[at(3, 2) + 3]).toBe(0);
	});

	test('counts a point past the part’s cutoff as covered whole, as the cut-out mesh draws it', () => {
		// A coverage map of seven tenths everywhere, past the cutoff of one half.
		const data = new Uint8Array([0, 0, 179, 255]);
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			samples: 2,
			parts: [
				{
					...SQUARE,
					colors: undefined,
					uvs: [0, 0, 1, 0, 1, 1, 0, 1],
					color: { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) },
					coverage: { width: 1, height: 1, data },
					alphaCutoff: 0.5,
				},
			],
			...BOUNDS,
		});
		const middle = (2 * 4 + 2) * 4;
		expect(bake.color.data[middle + 3]).toBe(255);
		expect(bake.surface.data[middle + 3]).toBe(255);
	});

	test('fills the edge around the object at one sample too', () => {
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 8, parts: [SQUARE], ...BOUNDS });
		// The square fills the cell's width and the middle of its height: the row under it is empty,
		// and takes the square's red with no coverage.
		const rows = [0, 1, 2, 3, 4, 5, 6, 7].map(
			(y) => bake.color.data[(y * 8 + 4) * 4 + 3] as number,
		);
		const below = rows.findIndex((alpha) => alpha > 0) - 1;
		expect(below).toBeGreaterThanOrEqual(0);
		const at = (below * 8 + 4) * 4;
		expect(Array.from(bake.color.data.slice(at, at + 4))).toEqual([255, 0, 0, 0]);
	});

	test('keeps the share of a texel that a pattern finer than the texel covers', () => {
		// Sixteen columns of coverage, every other one clear, over a cell four texels across: each
		// texel's four samples a side see two covered columns and two clear ones.
		const data = new Uint8Array(16 * 4);
		for (let x = 0; x < 16; x++) data[x * 4 + 2] = x % 2 === 0 ? 255 : 0;
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			samples: 4,
			parts: [
				{
					...SQUARE,
					colors: undefined,
					uvs: [0, 0, 1, 0, 1, 1, 0, 1],
					color: { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) },
					coverage: { width: 16, height: 1, data },
					alphaCutoff: 0.5,
				},
			],
			...BOUNDS,
		});
		const middle = (2 * 4 + 2) * 4;
		// The texel keeps the covered samples' colour and normal. The object covers half of every
		// texel, so each passes the cut, in the color and the surface alike.
		expect(Array.from(bake.color.data.slice(middle, middle + 3))).toEqual([255, 255, 255]);
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([128, 128]);
		expect(bake.color.data[middle + 3]).toBeGreaterThanOrEqual(128);
		expect(bake.surface.data[middle + 3]).toBe(bake.color.data[middle + 3] as number);
	});

	test('scales a view’s coverage so that its filtered cut covers the object’s share', () => {
		const side = 16;
		/** A view of `side` texels a side whose alphas `alphaOf` gives. */
		const view = (alphaOf: (x: number, y: number) => number) => {
			const color = new Uint8Array(side * side * 4);
			for (let y = 0; y < side; y++)
				for (let x = 0; x < side; x++) color[(y * side + x) * 4 + 3] = alphaOf(x, y);
			return { color, surface: Uint8Array.from(color) };
		};
		/** The share of the view that a bilinear lookup reads at or past one half, at fine points. */
		const filteredCover = (color: Uint8Array) => {
			const at = (x: number, y: number) =>
				x < 0 || y < 0 || x >= side || y >= side ? 0 : (color[(y * side + x) * 4 + 3] as number);
			const fine = 16;
			let covered = 0;
			for (let py = 0; py < side * fine; py++)
				for (let px = 0; px < side * fine; px++) {
					const fx = (px + 0.5) / fine - 0.5;
					const fy = (py + 0.5) / fine - 0.5;
					const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
					const [tx, ty] = [fx - x0, fy - y0];
					const value =
						(at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
						(at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
					if (value >= 127.5) covered++;
				}
			return covered / (fine * fine);
		};
		// Scattered texels that the object covers a quarter to a half of, as a sparse crown's rim
		// bakes: the cut must cover the object's share of the view in all.
		const sparse = view((x, y) => ((x * 7 + y * 3) % 5 === 0 ? 64 + ((x * 13 + y * 29) % 64) : 0));
		const share = Array.from({ length: side * side }, (_, k) => sparse.color[k * 4 + 3] as number)
			.map((alpha) => alpha / 255)
			.reduce((a, b) => a + b, 0);
		keepCover(sparse.color, sparse.surface, side, 0, 0, side);
		expect(filteredCover(sparse.color)).toBeGreaterThan(share * 0.9);
		expect(filteredCover(sparse.color)).toBeLessThan(share * 1.1);
		expect(sparse.surface).toEqual(
			Uint8Array.from(sparse.color, (value, k) => (k % 4 === 3 ? value : 0)),
		);
		// A solid block stays solid.
		const solid = view((x, y) => (x >= 4 && x < 12 && y >= 4 && y < 12 ? 255 : 0));
		keepCover(solid.color, solid.surface, side, 0, 0, side);
		expect(solid.color[(8 * side + 8) * 4 + 3]).toBe(255);
		expect(filteredCover(solid.color)).toBeCloseTo(64, 0);
	});

	test('gives the empty texels around the object its color, normal and depth, with no coverage', () => {
		const color = new Uint8Array(16 * 4);
		const surface = new Uint8Array(16 * 4);
		const covered = (1 * 4 + 1) * 4;
		color.set([200, 100, 50, 255], covered);
		surface.set([10, 20, 30, 255], covered);
		fillEdge(color, surface, 4, 0, 0, 4);
		const beside = (2 * 4 + 2) * 4;
		expect(Array.from(color.slice(beside, beside + 4))).toEqual([200, 100, 50, 0]);
		expect(Array.from(surface.slice(beside, beside + 4))).toEqual([10, 20, 30, 0]);
		// One ring reaches only the covered texel's neighbours.
		const far = (3 * 4 + 3) * 4;
		expect(Array.from(color.slice(far, far + 4))).toEqual([0, 0, 0, 0]);
	});

	test('gives a card the object’s widest reach and its full height', () => {
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			parts: [SQUARE],
			min: [-2, 0, -1],
			max: [2, 3, 1],
		});
		expect(bake.size[0]).toBeCloseTo(2 * Math.hypot(2, 1));
		expect(bake.size[1]).toBe(3);
		// The picture holds the object from every view, so its height is that of the box's diagonal.
		expect(bake.room).toBeCloseTo(Math.hypot(2 * Math.hypot(2, 1), 3) / 3);
		// Every view stores depth over that diagonal too.
		expect(bake.depth).toBeCloseTo(Math.hypot(2 * Math.hypot(2, 1), 3));
	});

	test('draws each view about the object’s vertical axis, where its card turns', () => {
		// The square stands one unit to the right of the axis, from x = 0.5 to 1.5.
		const right: ImpostorBakePart = {
			...SQUARE,
			positions: Array.from(SQUARE.positions, (v, k) => (k % 3 === 0 ? v + 1 : v)),
		};
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 6,
			parts: [right],
			min: [0.5, 0, 0],
			max: [1.5, 1, 0],
		});
		// The card reaches the square's far edge on both sides of the axis, so it is three wide.
		expect(bake.size[0]).toBeCloseTo(3);
		// Seen from the front, the square fills the cell's right third: the two thirds left of it hold
		// the axis and its mirror, which the square does not reach.
		const row = 3;
		const covered = [0, 1, 2, 3, 4, 5].map(
			(x) => (bake.color.data[(row * 6 + x) * 4 + 3] as number) > 127,
		);
		expect(covered).toEqual([false, false, false, false, true, true]);
	});

	test('stands the card on the object’s origin, with a sunk root in the picture', () => {
		// The square reaches from half a unit below the origin to half a unit above it.
		const sunk: ImpostorBakePart = {
			...SQUARE,
			positions: Array.from(SQUARE.positions, (v, k) => (k % 3 === 1 ? v - 0.5 : v)),
		};
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 8,
			parts: [sunk],
			min: [-0.5, -0.5, 0],
			max: [0.5, 0.5, 0],
		});
		// The card's height is the object's top above its origin, and the picture centres halfway up
		// it, as the card's quad does.
		expect(bake.size[1]).toBe(0.5);
		const pictureHeight = bake.room * bake.size[1];
		const middle = bake.size[1] / 2;
		/** The rows of the cell, from the bottom, that the square covers at the cell's middle column. */
		const rows = [0, 1, 2, 3, 4, 5, 6, 7].filter(
			(y) => (bake.color.data[(y * 8 + 4) * 4 + 3] as number) > 127,
		);
		// Each covered row's middle lies inside the square, from half a unit below the origin up.
		for (const y of rows) {
			const height = middle + ((y + 0.5) / 8 - 0.5) * pictureHeight;
			expect(height).toBeGreaterThan(-0.5);
			expect(height).toBeLessThan(0.5);
		}
		// The square's whole height lies in the picture: its rows span the square's height.
		expect(rows.length * (pictureHeight / 8)).toBeGreaterThan(0.75);
	});

	test('refuses a part with no colour and no map, a map without texture coordinates, and none at all', () => {
		const options = { atlas: FRONT, texels: 4, parts: [SQUARE], ...BOUNDS };
		expect(() =>
			bakeImpostorAtlas({ ...options, parts: [{ ...SQUARE, colors: undefined }] }),
		).toThrow(RangeError);
		expect(() =>
			bakeImpostorAtlas({
				...options,
				parts: [
					{
						...SQUARE,
						uvs: undefined,
						color: { width: 1, height: 1, data: new Uint8Array(4) },
					},
				],
			}),
		).toThrow(RangeError);
		expect(() => bakeImpostorAtlas({ ...options, parts: [] })).toThrow(RangeError);
	});

	test('refuses samples that are not a whole number from 1 to 8', () => {
		const options = { atlas: FRONT, texels: 4, parts: [SQUARE], ...BOUNDS };
		for (const samples of [0, 1.5, 9])
			expect(() => bakeImpostorAtlas({ ...options, samples })).toThrow(RangeError);
	});

	test('refuses bounds of no height, bounds below the origin and an atlas past the size limit', () => {
		const options = { atlas: FRONT, texels: 4, parts: [SQUARE], ...BOUNDS };
		expect(() => bakeImpostorAtlas({ ...options, min: [0, 0, 0], max: [1, 0, 0] })).toThrow(
			RangeError,
		);
		expect(() => bakeImpostorAtlas({ ...options, min: [0, -2, 0], max: [1, -1, 0] })).toThrow(
			RangeError,
		);
		expect(() =>
			bakeImpostorAtlas({ ...options, atlas: { columns: 64, rows: 64 }, texels: 128 }),
		).toThrow(RangeError);
	});
});

describe('a card must read as its mesh', () => {
	// The island's hand-baked tree cards measured against their meshes at one light: 34 to 79 per
	// cent brighter, their crown's shading spread 31 to 44 per cent lower, and their silhouette 8 to
	// 20 per cent off, because they bake one side view with fixed normals. The limits here sit well
	// inside those failures: a bake that misses them reads as another tree at its distance.
	test('stores a mid-tone in sRGB, so a card’s colour matches its mesh’s under the same light', () => {
		const mid = 0.5;
		const grey: ImpostorBakePart = {
			...SQUARE,
			colors: [mid, mid, mid, 1, mid, mid, mid, 1, mid, mid, mid, 1, mid, mid, mid, 1],
		};
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [grey], ...BOUNDS });
		const middle = (2 * 4 + 2) * 4;
		const [r, g, b] = bake.color.data.slice(middle, middle + 3) as Uint8Array;
		// sRGB of one half is 188; a linear store would read 128, 60 levels away.
		expect(Math.abs((r as number) - 188)).toBeLessThanOrEqual(3);
		expect(g).toBe(r);
		expect(b).toBe(r);
	});

	test('draws the object at the share of its bounds that the mesh covers', () => {
		// Bounds four times the square's area: the square covers a quarter of the cell.
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 8,
			parts: [SQUARE],
			min: [-1, 0, 0],
			max: [1, 2, 0],
		});
		let covered = 0;
		for (let at = 3; at < bake.color.data.length; at += 4)
			if ((bake.color.data[at] as number) > 127) covered++;
		const share = covered / (8 * 8);
		// Within a sixteenth of the quarter: a bake from the wrong mesh or bounds moves it further.
		expect(Math.abs(share - 0.25)).toBeLessThanOrEqual(0.0625);
	});

	test('stores enough views that no direction lies far from one of them', () => {
		/** The largest angle, over a spread of directions, to the stored view nearest each. */
		const worst = (views: number) => {
			const atlas = octahedralAtlas(views);
			let far = 0;
			const count = 512;
			for (let i = 0; i < count; i++) {
				// A Fibonacci sphere, so the sample spreads over every direction.
				const y = 1 - (2 * (i + 0.5)) / count;
				const radius = Math.sqrt(1 - y * y);
				const angle = i * Math.PI * (3 - Math.sqrt(5));
				const direction: [number, number, number] = [
					Math.cos(angle) * radius,
					y,
					Math.sin(angle) * radius,
				];
				const view = frameDirection(impostorFrame(direction, atlas), atlas);
				const dot = Math.min(
					1,
					direction[0] * view[0] + direction[1] * view[1] + direction[2] * view[2],
				);
				far = Math.max(far, (Math.acos(dot) * 180) / Math.PI);
			}
			return far;
		};
		// The octahedral grid's cells sit far apart: 4×4 holds 53 degrees at worst and 5×5 holds 42.5,
		// where the island's hand-made card holds one side view for every horizontal direction, 90
		// degrees at worst. A far crown needs about 25 cells; a hundred hold 23 degrees.
		expect(worst(25)).toBeLessThanOrEqual(45);
		expect(worst(16)).toBeGreaterThan(45);
	});
});
