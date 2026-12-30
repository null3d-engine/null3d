import { describe, expect, test } from 'bun:test';
import {
	bakeImpostorAtlas,
	type ImpostorBake,
	type ImpostorBakePart,
	spreadCover,
	storeOutline,
} from './bake';
import { frameDirection, impostorFrame, octahedralAtlas } from './octahedral';
import { normalPart } from './surface';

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

/** The normal that a bake stores at the texel whose bytes start at `at`, in the picture's frame. */
const normalAt = (bake: ImpostorBake, at: number): [number, number, number] => [
	normalPart(bake.surface.data[at] as number),
	normalPart(bake.surface.data[at + 1] as number),
	normalPart(bake.color.data[at + 3] as number),
];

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
		// The normal, +z, has no part across or up the picture, and all of it toward the viewer.
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([128, 128]);
		// The square lies on the plane through the view's middle, which the depth stores as one half.
		expect(bake.surface.data[middle + 2]).toBe(128);
	});

	test('stores the normal that the part gives, not the direction that its triangle faces', () => {
		// The part faces the +z view, but its own normals point along +x, across the picture.
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			parts: [{ ...SQUARE, normals: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0] }],
			...BOUNDS,
		});
		const middle = (2 * 4 + 2) * 4;
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([255, 128]);
	});

	test('stores a normal in the frame of the view that shows it', () => {
		// The square faces away from +z, so the view from behind shows its front.
		const atlas = { columns: 3, rows: 3 };
		const behind = Array.from({ length: 9 }, (_, i) => i).find(
			(i) => frameDirection(i, atlas)[2] < -0.99,
		) as number;
		const back = [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1];
		const bake = bakeImpostorAtlas({
			atlas,
			texels: 4,
			parts: [{ ...SQUARE, indices: [0, 2, 1, 0, 3, 2], normals: back }],
			...BOUNDS,
		});
		const row = (2 - Math.floor(behind / 3)) * 4 + 2;
		const at = (row * 12 + (behind % 3) * 4 + 2) * 4;
		expect(bake.surface.data[at + 3]).toBeGreaterThan(127);
		// The normal points at the viewer, whose code is the middle of the octahedral square.
		expect(Array.from(bake.surface.data.slice(at, at + 2))).toEqual([128, 128]);
	});

	test('draws a back face of a double-sided part, with its normal turned toward the eye', () => {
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
		// The engine's materials turn a back face's normal toward the eye, so the card stores +z,
		// as it would for the front face.
		expect(Array.from(bake.surface.data.slice(middle, middle + 2))).toEqual([128, 128]);
	});

	test('draws nothing from the back of a one-sided part', () => {
		const backwards: ImpostorBakePart = { ...SQUARE, indices: [0, 2, 1, 0, 3, 2] };
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [backwards], ...BOUNDS });
		expect(bake.color.data.every((byte, at) => at % 4 === 3 || byte === 0)).toBe(true);
		expect(bake.surface.data.every((byte, at) => at % 4 !== 3 || byte === 0)).toBe(true);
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
		expect(bake.surface.data[at(0, 2) + 3]).toBeGreaterThan(127);
		expect(bake.surface.data[at(3, 2) + 3]).toBeLessThan(128);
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
		expect(bake.surface.data[middle + 3]).toBeGreaterThan(128);
	});

	test('fills the edge around the object at one sample too', () => {
		const bake = bakeImpostorAtlas({ atlas: FRONT, texels: 8, parts: [SQUARE], ...BOUNDS });
		// The square fills the cell's width and the middle of its height: the row under it is empty,
		// and takes the square's red and its normal, which faces the viewer.
		const rows = [0, 1, 2, 3, 4, 5, 6, 7].map(
			(y) => bake.surface.data[(y * 8 + 4) * 4 + 3] as number,
		);
		const below = rows.findIndex((alpha) => alpha > 127) - 1;
		expect(below).toBeGreaterThanOrEqual(0);
		const at = (below * 8 + 4) * 4;
		expect(Array.from(bake.color.data.slice(at, at + 4))).toEqual([255, 0, 0, 255]);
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
		expect(bake.surface.data[middle + 3]).toBeGreaterThan(128);
	});

	test('spreads a view’s coverage into whole texels that keep each part’s share', () => {
		const side = 32;
		/** A view of `side` texels a side whose coverages `coverageOf` gives. */
		const view = (coverageOf: (x: number, y: number) => number) => {
			const color = new Uint8Array(side * side * 4);
			for (let y = 0; y < side; y++)
				for (let x = 0; x < side; x++) color[(y * side + x) * 4 + 3] = coverageOf(x, y);
			return { color, surface: Uint8Array.from(color) };
		};
		const coverage = (color: Uint8Array, x: number, y: number) =>
			color[(y * side + x) * 4 + 3] as number;
		/** The covered texels of a block of the view, and the object's share of the block in texels. */
		const block = (before: Uint8Array, after: Uint8Array, x0: number, x1: number) => {
			let [kept, share] = [0, 0];
			for (let y = 0; y < side; y++)
				for (let x = x0; x < x1; x++) {
					kept += coverage(after, x, y) / 255;
					share += coverage(before, x, y) / 255;
				}
			return { kept, share };
		};
		// A crown's view: a sparse rim a fifth covered on the left, and a core four fifths covered on
		// the right.
		const crown = view((x) => (x < 16 ? 51 : 204));
		const before = Uint8Array.from(crown.color);
		spreadCover(crown.color, crown.surface, side, 0, 0, side);
		for (let k = 3; k < crown.color.length; k += 4)
			expect([0, 255]).toContain(crown.color[k] as number);
		expect(crown.surface).toEqual(crown.color);
		// Each half keeps its own share, so the rim stays a scatter and the core keeps its gaps.
		for (const [x0, x1] of [
			[0, 16],
			[16, 32],
		] as const) {
			const { kept, share } = block(before, crown.color, x0, x1);
			expect(Math.abs(kept - share)).toBeLessThan(share * 0.05);
		}
		// The rim reaches the view's edge: every column of it keeps covered texels.
		for (let x = 0; x < 16; x++)
			expect(
				Array.from({ length: side }, (_, y) => coverage(crown.color, x, y)).some((c) => c > 0),
			).toBe(true);
		// A solid block stays solid, and no texel that the object misses gains coverage.
		const solid = view((x, y) => (x >= 4 && x < 12 && y >= 4 && y < 12 ? 255 : 0));
		const solidBefore = Uint8Array.from(solid.color);
		spreadCover(solid.color, solid.surface, side, 0, 0, side);
		expect(solid.color).toEqual(solidBefore);
	});

	test('stores how far each texel lies from the outline, and fills the empty ones beside it', () => {
		const side = 16;
		const color = new Uint8Array(side * side * 4);
		const surface = new Uint8Array(side * side * 4);
		const at = (x: number, y: number) => (y * side + x) * 4;
		// A block of eight columns from the left edge, over the whole height.
		for (let y = 0; y < side; y++)
			for (let x = 0; x < 8; x++) {
				color.set([200, 100 + x, 50, 255], at(x, y));
				surface.set([10, 20 + x, 30, 255], at(x, y));
			}
		const facing = new Uint8Array(side * side).fill(200);
		storeOutline(color, surface, facing, side, 0, 0, side);
		const alpha = (x: number) => (surface[at(x, 8) + 3] as number) / 255;
		// The scale runs over two texels each way, its least. One half is the outline.
		expect(alpha(6)).toBeCloseTo(0.5 + 1.5 / 4, 2);
		expect(alpha(7)).toBeCloseTo(0.5 + 0.5 / 4, 2);
		expect(alpha(8)).toBeCloseTo(0.5 - 0.5 / 4, 2);
		expect(alpha(9)).toBeCloseTo(0.5 - 1.5 / 4, 2);
		expect(alpha(11)).toBe(0);
		// The view's edge counts as empty, so an object that touches it ends there.
		expect(alpha(0)).toBeCloseTo(0.5 + 0.5 / 4, 2);
		// An empty texel takes the nearest covered one's color, normal and depth.
		expect(Array.from(color.slice(at(9, 8), at(9, 8) + 4))).toEqual([200, 107, 50, 200]);
		expect(Array.from(surface.slice(at(9, 8), at(9, 8) + 3))).toEqual([10, 27, 30]);
		// One farther out takes a normal of no length, so the smaller levels lean no way there.
		expect(Array.from(color.slice(at(14, 8), at(14, 8) + 4))).toEqual([0, 0, 0, 128]);
		expect(Array.from(surface.slice(at(14, 8), at(14, 8) + 3))).toEqual([128, 128, 0]);
	});

	test('measures the outline of a scattered view as a search over every texel does', () => {
		const side = 24;
		const color = new Uint8Array(side * side * 4);
		const surface = new Uint8Array(side * side * 4);
		for (let i = 0; i < side * side; i++) if ((i * 7919) % 11 < 3) color[i * 4 + 3] = 255;
		const cover = Uint8Array.from(color);
		const covered = (x: number, y: number) =>
			x >= 0 && y >= 0 && x < side && y < side && cover[(y * side + x) * 4 + 3] === 255;
		storeOutline(color, surface, new Uint8Array(side * side), side, 0, 0, side);
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++) {
				let least = Number.POSITIVE_INFINITY;
				for (let v = -1; v <= side; v++)
					for (let u = -1; u <= side; u++)
						if (covered(u, v) !== covered(x, y)) least = Math.min(least, Math.hypot(u - x, v - y));
				const stored = surface[(y * side + x) * 4 + 3] as number;
				const due = Math.round(255 * Math.max(0, 0.5 - (least - 0.5) / 6));
				// Inside, the scale depends on how thick the part is, which the next test holds.
				if (covered(x, y)) expect(stored).toBeGreaterThan(128);
				else expect(stored).toBe(due);
			}
	});

	test('stores a thin part as deep inside along its middle as a thick one', () => {
		const side = 64;
		const color = new Uint8Array(side * side * 4);
		const surface = new Uint8Array(side * side * 4);
		// A crown of 40 by 20 texels on a trunk three texels wide.
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++)
				if ((y >= 32 && y < 52 && x >= 12 && x < 52) || (y >= 8 && y < 32 && x >= 30 && x < 33))
					color[(y * side + x) * 4 + 3] = 255;
		storeOutline(color, surface, new Uint8Array(side * side), side, 0, 0, side);
		const alpha = (x: number, y: number) => (surface[(y * side + x) * 4 + 3] as number) / 255;
		expect(alpha(31, 20)).toBe(1);
		expect(alpha(30, 42)).toBe(1);
		// The trunk's side texels lie half a texel inside, a third of the way to its middle.
		expect(alpha(30, 20)).toBeCloseTo(0.5 + 0.5 / 3, 2);
		expect(alpha(29, 20)).toBeCloseTo(0.5 - 0.5 / 16, 2);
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
		// The bounds are symmetric about x and z, so their middle stands above the origin only.
		expect(bake.offset).toEqual([0, 1.5, 0]);
	});

	test('draws each view about the bounds’ middle, where its card stands', () => {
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
		// The picture centres on the square, so it is as wide as the square and the card moves to it.
		expect(bake.size[0]).toBeCloseTo(1);
		expect(bake.offset).toEqual([1, 0.5, 0]);
		// Seen from the front, the square fills the cell across.
		const row = 3;
		const covered = [0, 1, 2, 3, 4, 5].map(
			(x) => (bake.surface.data[(row * 6 + x) * 4 + 3] as number) > 127,
		);
		expect(covered).toEqual([true, true, true, true, true, true]);
	});

	test('centres the picture on the bounds’ middle for a crown below the origin and off the axis', () => {
		// A square from (-1.5, -0.5) to (0.5, 0.5), so its bounds' middle is half a unit left of the
		// origin and on it vertically.
		const crown: ImpostorBakePart = {
			...SQUARE,
			positions: [-1.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -1.5, 0.5, 0],
		};
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 8,
			parts: [crown],
			min: [-1.5, -0.5, 0],
			max: [0.5, 0.5, 0],
		});
		const reach = Math.hypot(1, 0);
		const radius = Math.hypot(reach, 0.5);
		// The card keeps its width on the middle of the bounds, its height of the object's top above
		// the origin, and hands the offset to `createImpostors` so the picture lands on the crown.
		expect(bake.size[0]).toBeCloseTo(2 * reach);
		expect(bake.size[1]).toBe(0.5);
		expect(bake.offset).toEqual([-0.5, 0, 0]);
		expect(bake.room).toBeCloseTo((2 * radius) / 0.5);
		expect(bake.depth).toBeCloseTo(2 * radius);
		// The square fills the picture across, so the middle row is covered edge to edge.
		const row = 4;
		const covered = [0, 1, 2, 3, 4, 5, 6, 7].map(
			(x) => (bake.surface.data[(row * 8 + x) * 4 + 3] as number) > 127,
		);
		expect(covered).toEqual([true, true, true, true, true, true, true, true]);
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
		// The card's height is the object's top above its origin, and the picture centres on the
		// bounds' middle, which here is the origin.
		expect(bake.size[1]).toBe(0.5);
		expect(bake.offset).toEqual([0, 0, 0]);
		const pictureHeight = bake.room * bake.size[1];
		const middle = 0;
		/** The rows of the cell, from the bottom, that the square covers at the cell's middle column. */
		const rows = [0, 1, 2, 3, 4, 5, 6, 7].filter(
			(y) => (bake.surface.data[(y * 8 + 4) * 4 + 3] as number) > 127,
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

	test('finds the light through the leaves, and tells them from the wood by color', () => {
		const half = (left: number, tint: readonly [number, number, number], share?: number) => ({
			...SQUARE,
			positions: [left, 0, 0, left + 0.5, 0, 0, left + 0.5, 1, 0, left, 1, 0],
			colors: new Array(12).fill(1),
			tint,
			...(share !== undefined && {
				diffuseTransmission: share,
				diffuseTransmissionColor: [0.7, 1, 0.3] as const,
			}),
		});
		const green = [0.05, 0.1, 0.02] as [number, number, number];
		const brown = [0.2, 0.13, 0.08] as [number, number, number];
		const bakeOf = (...parts: ImpostorBakePart[]) =>
			bakeImpostorAtlas({ atlas: FRONT, texels: 16, parts, ...BOUNDS }).leafLight;
		const light = bakeOf(half(-0.5, green, 0.1), half(0, brown));
		expect(light?.share).toBeCloseTo(0.1, 6);
		light?.color.forEach((value, k) => {
			expect(value).toBeCloseTo([0.7, 1, 0.3][k] as number, 6);
		});
		const leafPart = (color: readonly number[]) => {
			const sum = color.reduce((total, value) => total + value, 0);
			const dot = color.reduce((total, v, k) => total + v * (light?.mask[k] as number), 0);
			return Math.max(0, Math.min(1, dot / sum));
		};
		expect(leafPart(green)).toBe(1);
		expect(leafPart(brown)).toBe(0);
		// The shade that the bake adds does not move a leaf toward the wood.
		expect(leafPart(green.map((value) => value * 0.2))).toBe(1);
		// Leaves alone pass light everywhere, and an object that lets none through has no leaf light.
		expect(bakeOf(half(-0.5, green, 0.1))?.mask).toEqual([1, 1, 1]);
		expect(bakeOf(half(-0.5, green))).toBeUndefined();
		expect(() => bakeOf(half(0, green, 2))).toThrow('diffuse transmission of 2');
		expect(() =>
			bakeOf({ ...half(0, green, 0.1), diffuseTransmissionColor: [1, Number.NaN, 0] }),
		).toThrow('diffuse transmission color');
		// Wood of the leaves' own color, lighter or darker, differs from them by rounding alone.
		for (const light of [0.4, 1, 3]) {
			const wood = [green[0] * light, green[1] * light, green[2] * light] as const;
			expect(bakeOf(half(-0.5, green, 0.1), half(0, wood))?.mask).toEqual([1, 1, 1]);
		}
	});

	test('gives the cards the roughness of what the views show, each part by its share', () => {
		const half = (left: number, z: number, roughness: number): ImpostorBakePart => ({
			...SQUARE,
			positions: [left, 0, z, left + 0.5, 0, z, left + 0.5, 1, z, left, 1, z],
			roughness,
		});
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 4,
			// Two halves side by side, and a part behind the first that the view never shows.
			parts: [half(-0.5, 0, 0.2), half(0, 0, 0.8), half(-0.5, -0.1, 0)],
			...BOUNDS,
		});
		expect(bake.roughness).toBeCloseTo(0.5, 3);
		// A part without a roughness lights fully matte, as the standard material does.
		expect(
			bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [SQUARE], ...BOUNDS }).roughness,
		).toBe(1);
		expect(() =>
			bakeImpostorAtlas({ atlas: FRONT, texels: 4, parts: [half(0, 0, 1.5)], ...BOUNDS }),
		).toThrow(RangeError);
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

	test('darkens the texels that the object shelters from the sky, and leaves the open face bright', () => {
		// A card fills the view from x 0 to 1, facing +z, and a short wall stands across its left
		// edge, reaching a third of the way toward the eye.
		const face: ImpostorBakePart = {
			positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
			normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
			colors: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			indices: [0, 1, 2, 0, 2, 3],
		};
		const wall: ImpostorBakePart = {
			positions: [0, 0, 0, 0, 0, 0.3, 0, 1, 0.3, 0, 1, 0],
			normals: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
			colors: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			indices: [0, 1, 2, 0, 2, 3],
		};
		const options = {
			atlas: FRONT,
			texels: 16,
			parts: [face, wall],
			min: [0, 0, 0] as const,
			max: [1, 1, 0.3] as const,
		};
		const open = bakeImpostorAtlas(options);
		const shaded = bakeImpostorAtlas({ ...options, occlusion: 1, occlusionReach: 0.15 });
		/** The mean red of the covered texels of one column, from the bottom up. */
		const column = (bake: typeof open, x: number) => {
			let sum = 0;
			let count = 0;
			for (let y = 0; y < 16; y++) {
				const at = (y * 16 + x) * 4;
				if ((bake.surface.data[at + 3] as number) < 128) continue;
				sum += bake.color.data[at] as number;
				count++;
			}
			return count === 0 ? 0 : sum / count;
		};
		// The wall stands at the left edge: the texels beside it lose part of their sky, and those
		// across the open face keep all of theirs.
		expect(column(shaded, 0)).toBeLessThan(column(open, 0) - 10);
		expect(column(shaded, 1)).toBeLessThan(column(open, 1));
		expect(column(shaded, 15)).toBe(column(open, 15));
		// A cut-out wall lets the ray through its clear texels, as the mesh's own leaves do.
		const clearWall: ImpostorBakePart = {
			...wall,
			uvs: [0, 0, 1, 0, 1, 1, 0, 1],
			color: { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) },
			coverage: { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) },
		};
		const clear = bakeImpostorAtlas({
			...options,
			parts: [face, clearWall],
			occlusion: 1,
			occlusionReach: 0.15,
		});
		expect(column(clear, 0)).toBe(column(open, 0));
		// Coverage and the surface atlas do not change, since only the light of the picture does.
		expect(shaded.surface.data).toEqual(open.surface.data);
		for (let at = 3; at < shaded.color.data.length; at += 4)
			expect(shaded.color.data[at]).toBe(open.color.data[at] as number);
	});

	test('leaves the bake byte-identical when the occlusion is off', () => {
		const defaulted = bakeImpostorAtlas({ atlas: FRONT, texels: 8, parts: [SQUARE], ...BOUNDS });
		const off = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 8,
			parts: [SQUARE],
			...BOUNDS,
			occlusion: 0,
			occlusionReach: 0.25,
		});
		expect(off.color.data).toEqual(defaulted.color.data);
		expect(off.surface.data).toEqual(defaulted.surface.data);
	});

	test('refuses an occlusion strength outside 0 to 1 and a reach that is not a length', () => {
		const options = { atlas: FRONT, texels: 4, parts: [SQUARE], ...BOUNDS };
		for (const occlusion of [-0.1, 1.5, Number.NaN])
			expect(() => bakeImpostorAtlas({ ...options, occlusion })).toThrow(RangeError);
		for (const occlusionReach of [0, -0.5, Number.POSITIVE_INFINITY, Number.NaN])
			expect(() => bakeImpostorAtlas({ ...options, occlusionReach })).toThrow(RangeError);
	});

	test('stores the mean normal of a texel’s samples, shorter the more they differ', () => {
		// Two halves of a square lean 60 degrees to either side, so a texel across their seam holds a
		// normal half as long.
		const side = Math.sqrt(3) / 2;
		const half = (from: number, lean: number): ImpostorBakePart => ({
			positions: [from, 0, 0, from + 0.5, 0, 0, from + 0.5, 1, 0, from, 1, 0],
			normals: [0, 1, 2, 3].flatMap(() => [lean, 0, 0.5]),
			colors: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			indices: [0, 1, 2, 0, 2, 3],
		});
		const bake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 9,
			samples: 2,
			parts: [half(-0.5, -side), half(0, side)],
			...BOUNDS,
		});
		const seam = normalAt(bake, (4 * 9 + 4) * 4);
		expect(Math.hypot(...seam)).toBeCloseTo(0.5, 1);
		expect(seam[2]).toBeCloseTo(0.5, 1);
		expect(Math.hypot(...normalAt(bake, (4 * 9 + 6) * 4))).toBeCloseTo(1, 1);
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
		for (let at = 3; at < bake.surface.data.length; at += 4)
			if ((bake.surface.data[at] as number) > 127) covered++;
		const share = covered / (8 * 8);
		// Within a sixteenth of the quarter: a bake from the wrong mesh or bounds moves it further.
		expect(Math.abs(share - 0.25)).toBeLessThanOrEqual(0.0625);
	});

	test('stores enough views that no direction lies far from one of them', () => {
		/** The largest angle, over a spread of directions from above, to the view that shows each. */
		const worst = (views: number) => {
			const atlas = octahedralAtlas(views);
			let far = 0;
			const count = 512;
			for (let i = 0; i < count; i++) {
				// A Fibonacci spread over the upper half of the sphere, which the views cover.
				const y = 1 - (i + 0.5) / count;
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
		// The views sit far apart: 4×4 holds 39 degrees at worst, 5×5 holds 33.5 and 10×10 holds
		// 15, where the island's hand-made card holds one side view for every horizontal direction,
		// 90 degrees at worst. A far crown needs about 25 views.
		expect(worst(25)).toBeLessThanOrEqual(35);
		expect(worst(16)).toBeGreaterThan(35);
		expect(worst(100)).toBeLessThanOrEqual(16);
	});

	test('thins the leaf cards to the keep share before it draws them', () => {
		/** One card of half a unit's width, centred at `x`, with its card record's rank. */
		const card = (x: number, rank: number): ImpostorBakePart => ({
			positions: [x - 0.25, 0, 0, x + 0.25, 0, 0, x + 0.25, 1, 0, x - 0.25, 1, 0],
			normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
			colors: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
			indices: [0, 1, 2, 0, 2, 3],
			// Each vertex grows about its card's middle, and holds the card's rank in the crown.
			records: [
				x,
				0.5,
				0,
				rank * 65536,
				x,
				0.5,
				0,
				rank * 65536,
				x,
				0.5,
				0,
				rank * 65536,
				x,
				0.5,
				0,
				rank * 65536,
			],
		});
		const bounds = { min: [-1, 0, 0] as const, max: [1, 1, 0] as const };
		/** The covered texels of each half of the cell, across the width. */
		const halves = (keep: number) => {
			const bake = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 16,
				parts: [card(-0.5, 0.1), card(0.5, 0.9)],
				keep,
				...bounds,
			});
			let left = 0;
			let right = 0;
			for (let y = 0; y < 16; y++)
				for (let x = 0; x < 16; x++)
					if ((bake.surface.data[(y * 16 + x) * 4 + 3] as number) > 127) {
						if (x < 8) left++;
						else right++;
					}
			return { left, right };
		};
		// With every card kept, both cards draw, one each side of the middle.
		const whole = halves(1);
		expect(whole.left).toBeGreaterThan(0);
		expect(whole.right).toBeGreaterThan(0);
		// At half the cards, the early card grows about its middle and the late one shrinks to its
		// anchor, which draws no area. The kept card's growth stays on its own side.
		const half = halves(0.5);
		expect(half.left).toBeGreaterThan(whole.left);
		expect(half.right).toBe(0);
	});

	test('reads the maps at the mip level that the part names', () => {
		// Four primary colors at the map's corners: the full map draws them apart, and its first
		// smaller level filters them into one grey, in linear light, as a GPU's mip does.
		const data = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 255]);
		const map = { width: 2, height: 2, data };
		const uvs = [0, 0, 1, 0, 1, 1, 0, 1];
		const greys = (mip: number) => {
			const bake = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 8,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs,
						indices: SQUARE.indices,
						color: map,
						mip,
					},
				],
				...BOUNDS,
			});
			let found = 0;
			for (let at = 0; at < bake.color.data.length; at += 4) {
				const [r, g, b, a] = [
					bake.color.data[at] as number,
					bake.color.data[at + 1] as number,
					bake.color.data[at + 2] as number,
					bake.surface.data[at + 3] as number,
				];
				if (a > 127 && Math.max(r, g, b) - Math.min(r, g, b) <= 4 && Math.max(r, g, b) > 0) found++;
			}
			return found;
		};
		expect(greys(0)).toBe(0);
		expect(greys(1)).toBeGreaterThan(0);

		// A map that repeats still repeats at the smaller level: the square's coordinates run over two
		// repeats, and both halves draw the map's own two colors.
		const bands = new Uint8Array(4 * 4 * 4);
		for (let i = 0; i < 16; i++) bands.set(i % 4 < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
		const reds = (mip: number) => {
			const { data } = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 16,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs: uvs.map((v) => v * 2),
						indices: SQUARE.indices,
						color: { width: 4, height: 4, data: bands, wrap: 'repeat', tiles: 1 },
						mip,
					},
				],
				...BOUNDS,
			}).color;
			let count = 0;
			for (let at = 0; at < data.length; at += 4)
				if ((data[at + 3] as number) > 0 && (data[at] as number) > (data[at + 2] as number))
					count++;
			return count;
		};
		expect(reds(0)).toBeGreaterThan(0);
		expect(Math.abs(reds(1) - reds(0))).toBeLessThan(reds(0) * 0.2);

		// A leaf map's transparent space does not wash its colour at the smaller level: the colour
		// is weighted by the alpha, as the GPU filters a map with soft cut-out edges.
		const leaf = new Uint8Array([
			255, 0, 0, 255, 255, 255, 255, 0, 255, 255, 255, 0, 255, 255, 255, 0,
		]);
		const covered = new Uint8Array(16);
		for (let i = 0; i < 4; i++) {
			covered[i * 4 + 2] = 255;
			covered[i * 4 + 3] = 255;
		}
		const leafBake = bakeImpostorAtlas({
			atlas: FRONT,
			texels: 8,
			parts: [
				{
					positions: SQUARE.positions,
					normals: SQUARE.normals,
					uvs,
					indices: SQUARE.indices,
					color: { width: 2, height: 2, data: leaf },
					coverage: { width: 2, height: 2, data: covered },
					mip: 1,
				},
			],
			...BOUNDS,
		});
		let red = 0;
		for (let at = 0; at < leafBake.color.data.length; at += 4)
			if (
				(leafBake.surface.data[at + 3] as number) > 127 &&
				(leafBake.color.data[at] as number) > 200 &&
				(leafBake.color.data[at + 1] as number) < 20
			)
				red++;
		expect(red).toBeGreaterThan(0);
	});

	test('keeps the leaves of a cut-out whose smaller levels average them away', () => {
		// One texel in four is a leaf, so each level past the first stands under the cutoff everywhere.
		const size = 16;
		const color = new Uint8Array(size * size * 4).fill(255);
		const leaves = new Uint8Array(size * size * 4).fill(255);
		for (let y = 0; y < size; y++)
			for (let x = 0; x < size; x++)
				if (x % 4 >= 2 || y % 4 >= 2) leaves[(y * size + x) * 4 + 2] = 0;
		const covered = (mip: number) => {
			const bake = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 32,
				samples: 4,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs: [0, 0, 1, 0, 1, 1, 0, 1],
						indices: SQUARE.indices,
						color: { width: size, height: size, data: color },
						coverage: { width: size, height: size, data: leaves },
						mip,
					},
				],
				...BOUNDS,
			});
			let found = 0;
			for (let at = 3; at < bake.color.data.length; at += 4) if (bake.color.data[at] !== 0) found++;
			return found;
		};
		const full = covered(0);
		expect(full).toBeGreaterThan(0);
		for (const mip of [1, 2, 4]) expect(covered(mip)).toBeGreaterThan(full / 2);
	});

	test('cuts a smaller level to the share that the full coverage map keeps', () => {
		// Small round leaves at places and sizes of their own. Two levels down, a plain average takes
		// most of them under the cutoff.
		const size = 64;
		const color = new Uint8Array(size * size * 4).fill(255);
		const leaves = new Uint8Array(size * size * 4).fill(255);
		for (let at = 2; at < leaves.length; at += 4) leaves[at] = 0;
		let seed = 7;
		const next = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		for (let k = 0; k < 90; k++) {
			const [cx, cy, wide] = [next() * size, next() * size, 1 + next() * 1.4];
			for (let y = 0; y < size; y++)
				for (let x = 0; x < size; x++)
					if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < wide) leaves[(y * size + x) * 4 + 2] = 255;
		}
		const covered = (mip: number) => {
			const bake = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 64,
				samples: 4,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs: [0, 0, 1, 0, 1, 1, 0, 1],
						indices: SQUARE.indices,
						color: { width: size, height: size, data: color },
						coverage: { width: size, height: size, data: leaves },
						mip,
					},
				],
				...BOUNDS,
			});
			// The surface atlas's alpha holds the distance from the outline, past a half inside it.
			let found = 0;
			for (let at = 3; at < bake.surface.data.length; at += 4)
				if ((bake.surface.data[at] as number) >= 128) found++;
			return found;
		};
		const full = covered(0);
		for (const mip of [1, 2, 3])
			expect(Math.abs(covered(mip) - full), `mip ${mip}`).toBeLessThan(full * 0.15);
	});

	test('keeps solid clumps beside loose needles, since each level averages the plain one', () => {
		// Solid clumps on the left and single texels on the right. A level made from a scaled one
		// would fill the needles up and lose the clumps, though the cut keeps the same share.
		const size = 64;
		const map = new Uint8Array(size * size * 4).fill(255);
		for (let at = 2; at < map.length; at += 4) map[at] = 0;
		let seed = 7;
		const next = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		for (let y = 0; y < size; y += 8)
			for (let x = 0; x < size / 2; x += 8) {
				const wide = next() < 0.5 ? 5 : 4;
				for (let v = y; v < y + wide; v++)
					for (let u = x; u < x + wide; u++) map[(v * size + u) * 4 + 2] = 255;
			}
		for (let y = 0; y < size; y++)
			for (let x = size / 2; x < size; x++) if (next() < 0.3) map[(y * size + x) * 4 + 2] = 255;
		const clumps = (mip: number) => {
			const { surface } = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 64,
				samples: 4,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs: [0, 0, 1, 0, 1, 1, 0, 1],
						indices: SQUARE.indices,
						color: { width: size, height: size, data: new Uint8Array(size * size * 4).fill(255) },
						coverage: { width: size, height: size, data: map },
						mip,
					},
				],
				...BOUNDS,
			});
			let found = 0;
			for (let at = 3; at < surface.data.length; at += 4)
				if ((at >> 2) % surface.width < surface.width / 2 && (surface.data[at] as number) >= 128)
					found++;
			return found;
		};
		expect(clumps(3)).toBeGreaterThan(clumps(0) * 0.7);
	});

	test('stops at the last level that holds a small leaf, and keeps a solid map solid', () => {
		const covered = (coverage: Uint8Array, mip: number, alphaCutoff: number) => {
			const bake = bakeImpostorAtlas({
				atlas: FRONT,
				texels: 32,
				samples: 4,
				parts: [
					{
						positions: SQUARE.positions,
						normals: SQUARE.normals,
						uvs: [0, 0, 1, 0, 1, 1, 0, 1],
						indices: SQUARE.indices,
						color: { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4).fill(255) },
						coverage: { width: 64, height: 64, data: coverage },
						alphaCutoff,
						mip,
					},
				],
				...BOUNDS,
			});
			let found = 0;
			// The surface atlas's alpha holds the distance from the outline, past a half inside it.
			for (let at = 3; at < bake.surface.data.length; at += 4)
				if ((bake.surface.data[at] as number) >= 128) found++;
			return found;
		};
		// One leaf of 4 by 4 texels: five levels down, eight times its mean lies under the cutoff.
		const leaf = new Uint8Array(64 * 64 * 4).fill(255);
		// A solid map with one clear texel: a scale under 1 would lay its levels on the cutoff.
		const solid = leaf.slice();
		solid[2] = 0;
		for (let at = 2; at < leaf.length; at += 4)
			if ((at >> 2) % 64 >= 4 || at >> 2 >= 4 * 64) leaf[at] = 0;
		expect(covered(leaf, 0, 0.5)).toBeGreaterThan(0);
		expect(covered(leaf, 6, 0.5)).toBeGreaterThan(0);
		for (const cutoff of [0.33, 0.55])
			expect(covered(solid, 6, cutoff)).toBeGreaterThan(covered(solid, 0, cutoff) * 0.95);
		// One solid column in four, cut at a fifth: the level's even quarter shows whole, and stays so.
		const columns = leaf.map((_, at) => ((at >> 2) % 4 === 0 ? 255 : 0));
		expect(covered(columns, 2, 0.2)).toBeGreaterThan(covered(columns, 0, 0.2) * 1.5);
	});
});
