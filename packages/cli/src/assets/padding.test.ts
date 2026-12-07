import { describe, expect, it } from 'bun:test';
import { Document, type Primitive } from '@gltf-transform/core';
import { KHRMaterialsVariants, KHRTextureTransform } from '@gltf-transform/extensions';
import { transcodeLevel } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import {
	type EncodedTexture,
	encodePixels,
	keyValue,
	PADDING_KEY,
	paddingMark,
	type TextureJob,
	withKeyValue,
} from './encoder.js';
import { encodeOnce } from './encoder-pool.js';
import { resizeIslands, srgbToLinear } from './images.js';
import {
	type CoverageGroup,
	centerMask,
	coverageMask,
	DARK_LIMIT,
	ENCODE_NOISE,
	gutterChanged,
	type ImageFormat,
	islandMasks,
	padImage,
	padIslands,
	pureBlackShare,
	WRAP,
} from './padding.js';
import { textureCoverage } from './textures.js';

/** One group of triangles, read with the same wrap mode on both axes. */
const group = (uvs: number[], wrap: CoverageGroup['wrapS'] = WRAP.repeat): CoverageGroup => ({
	wrapS: wrap,
	wrapT: wrap,
	uvs: Float32Array.from(uvs),
});

/** The mask's rows as strings of 0 and 1, top row first. */
const rows = (mask: Uint8Array, width: number) =>
	Array.from({ length: mask.length / width }, (_, y) =>
		Array.from(mask.subarray(y * width, (y + 1) * width)).join(''),
	);

/** An image of a color with a black gutter wherever the mask is 0. */
function islandImage(mask: Uint8Array, width: number, color: number[]) {
	const data = new Uint8Array(mask.length * 4);
	for (let i = 0; i < mask.length; i++) data.set(mask[i] === 1 ? color : [0, 0, 0, 255], i * 4);
	return { width, height: mask.length / width, data };
}

describe('the island mask', () => {
	it('marks every texel that a triangle touches, and no other', () => {
		// The left half of an 8 x 4 image, as two triangles.
		const mask = coverageMask([group([0, 0, 0.5, 0, 0, 1, 0.5, 0, 0.5, 1, 0, 1])], 8, 4);
		expect(rows(mask, 8)).toEqual(['11110000', '11110000', '11110000', '11110000']);
	});

	it('keeps a sliver thinner than a texel', () => {
		const mask = coverageMask([group([0.3, 0, 0.31, 0, 0.3, 1])], 10, 4);
		expect(rows(mask, 10)).toEqual(Array(4).fill('0001000000'));
	});

	it('counts a center only when the stored and the source triangles both cover it', () => {
		// In an 8 x 1 image, one stored square covers the centers of the third and fourth columns,
		// and its source square only the fourth's. Another source square covers the centers of the
		// seventh column, and its stored square stops short of them. The texels that a triangle
		// touches come from the stored squares alone.
		const square = (left: number, right: number) => [
			left,
			0,
			right,
			0,
			left,
			1,
			right,
			0,
			right,
			1,
			left,
			1,
		];
		const groups = [
			{ ...group(square(0.25, 0.5)), unrounded: Float32Array.from(square(0.38, 0.5)) },
			{ ...group(square(0.75, 0.8)), unrounded: Float32Array.from(square(0.75, 0.82)) },
		];
		expect(rows(centerMask(groups, 8, 1), 8)).toEqual(['00010000']);
		expect(rows(coverageMask(groups, 8, 1), 8)).toEqual(['00110010']);
	});

	it('encodes again when only the source triangles of a texture differ', async () => {
		let encodes = 0;
		const encode = encodeOnce(async () => {
			encodes++;
			return {} as EncodedTexture;
		});
		const job = { bytes: new Uint8Array(4), kind: 'color', codec: 'etc1s', maxSide: 8, padding: 8 };
		const stored = group([0, 0, 0.5, 0, 0, 0.5]);
		const unrounded = { ...stored, unrounded: Float32Array.of(0, 0, 0.6, 0, 0, 0.6) };
		for (const coverage of [[stored], [stored], [unrounded]])
			await encode({ ...job, coverage } as TextureJob);
		expect(encodes).toBe(2);
	});

	it('wraps a triangle across the image edge when the sampler repeats', () => {
		// Coordinates that 32-bit floats hold exactly, so no rounding moves an edge onto a texel.
		const mask = coverageMask(
			[group([0.875, 0, 1.25, 0, 0.875, 0.125, 1.25, 0, 1.25, 0.125, 0.875, 0.125])],
			8,
			8,
		);
		expect(rows(mask, 8)[0]).toBe('11000001');
		expect(rows(mask, 8).slice(1)).toEqual(Array(7).fill('00000000'));
	});

	it('takes a tiled surface as all island', () => {
		const mask = coverageMask([group([0, 0, 20, 0, 0, 20])], 8, 8);
		expect(mask.every((v) => v === 1)).toBe(true);
	});

	it('clamps a triangle past the image when the sampler clamps', () => {
		const mask = coverageMask([group([-1, -1, 0.2, -1, -1, 0.2], WRAP.clamp)], 10, 10);
		expect(rows(mask, 10)[0]?.startsWith('11')).toBe(true);
		expect(mask.filter((v) => v === 1).length).toBeLessThan(10);
	});

	it('marks the edge texels that a clamped triangle wholly past the image reads', () => {
		const mask = coverageMask([group([1.1, 0.1, 1.3, 0.1, 1.1, 0.4], WRAP.clamp)], 8, 8);
		expect(rows(mask, 8)).toEqual([
			'00000001',
			'00000001',
			'00000001',
			'00000001',
			'00000000',
			'00000000',
			'00000000',
			'00000000',
		]);
	});

	it('marks the texels of a face whose corners meet in a point or lie on a line', () => {
		// A palette's swatch: every corner at one point inside texel (2, 1).
		const point = coverageMask([group([0.3, 0.15, 0.3, 0.15, 0.3, 0.15])], 8, 8);
		expect(rows(point, 8).slice(0, 3)).toEqual(['00000000', '00100000', '00000000']);
		// A point on a texel corner touches the four texels that bilinear filtering reads there.
		const corner = coverageMask([group([0.25, 0.25, 0.25, 0.25, 0.25, 0.25])], 8, 8);
		expect(rows(corner, 8).slice(0, 3)).toEqual(['00000000', '01100000', '01100000']);
		// A gradient strip: the corners on one row.
		const line = coverageMask([group([0.05, 0.55, 0.45, 0.55, 0.25, 0.55])], 8, 8);
		expect(rows(line, 8)[4]).toBe('11110000');
		expect(line.filter((v) => v === 1).length).toBe(4);
	});

	it('marks only the columns of a thin strip that repeats many times down the texture', () => {
		// A cable or trunk strip, under a texel wide, that repeats twenty times down the texture.
		const strip = [0.2, 0, 0.3, 0, 0.2, 20, 0.3, 0, 0.3, 20, 0.2, 20];
		expect(rows(coverageMask([group(strip)], 8, 8), 8)).toEqual(Array(8).fill('01100000'));
		expect(rows(coverageMask([group(strip, WRAP.mirror)], 8, 8), 8)).toEqual(
			Array(8).fill('01100000'),
		);
	});

	it('marks large and tiled triangles quickly', () => {
		const side = 4096;
		const start = performance.now();
		// A thousand walls that each read the whole texture, a thousand that each read a different
		// half of it, and a sliver across it.
		const walls = Array.from({ length: 1000 }, () => [0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]).flat();
		const halves = Array.from({ length: 1000 }, (_, k) => [k / 1000, 0, 1, 0, 0, 1]).flat();
		const full = coverageMask([group(walls), group(halves)], side, side);
		expect(full.every((v) => v === 1)).toBe(true);
		const open = coverageMask(
			[group(halves), group([0, 0, 1, 0.001, 0, 0.002]), group([0, 0, 3, 0, 0, 3])],
			side,
			side,
		);
		expect(open.every((v) => v === 1)).toBe(true);
		expect(performance.now() - start).toBeLessThan(scaledBudget(5000));
	});
});

describe('the gutter fill', () => {
	const width = 32;
	// Two islands on a black gutter: a red block at the left and a green one at the right.
	const mask = new Uint8Array(width * width);
	for (let y = 4; y < 12; y++)
		for (let x = 2; x < 10; x++) {
			mask[y * width + x] = 1;
			mask[(y + 14) * width + x + 18] = 1;
		}

	it('copies the island edge into the ring and leaves no black texel', () => {
		const image = islandImage(mask, width, [200, 40, 40, 255]);
		const gutter = padImage(image, mask, 2, 'data');
		expect(gutter).toBeCloseTo(1 - 128 / (width * width), 6);
		// The ring next to an island of one color is that color.
		expect([...image.data.subarray((4 * width + 10) * 4, (4 * width + 10) * 4 + 4)]).toEqual([
			200, 40, 40, 255,
		]);
		expect(pureBlackShare(image)).toBe(0);
		for (let i = 0; i < width * width; i++)
			expect(image.data[i * 4]! + image.data[i * 4 + 1]! + image.data[i * 4 + 2]!).toBeGreaterThan(
				200,
			);
	});

	it('measures the share of pure black texels, over the image or over its gutter', () => {
		const image = islandImage(mask, width, [200, 40, 40, 255]);
		const islands = 128;
		expect(pureBlackShare(image)).toBe(1 - islands / (width * width));
		expect(pureBlackShare(image, mask)).toBe(1);
		// A see-through black texel still counts, and a texel one step from black does not.
		image.data.set([0, 0, 0, 0], 0);
		image.data.set([0, 0, 1, 255], 4);
		expect(pureBlackShare(image, mask)).toBe(1 - 1 / (width * width - islands));
		padImage(image, mask, 2, 'data');
		expect(pureBlackShare(image, mask)).toBe(0);
		expect(
			pureBlackShare({ width: 1, height: 1, data: new Uint8Array(4) }, new Uint8Array([1])),
		).toBe(0);
	});

	it('averages a color map in linear light, so far colors do not mix darker', () => {
		const image = islandImage(mask, width, [220, 40, 40, 255]);
		for (let i = 0; i < mask.length; i++)
			if (mask[i] === 1 && i % width >= 16) image.data.set([40, 60, 220, 255], i * 4);
		padImage(image, mask, 2, 'color');
		const light = (i: number) =>
			[0, 1, 2].reduce((sum, c) => sum + srgbToLinear(image.data[i * 4 + c]!) / 65535, 0);
		const darkestIsland = Math.min(light(4 * width + 2), light(18 * width + 20));
		// A texel far from both islands, which takes the average of the two.
		expect(light(31 * width)).toBeGreaterThan(0.9 * darkestIsland);
	});

	it('leaves the islands as they were', () => {
		const image = islandImage(mask, width, [10, 220, 90, 255]);
		const before = image.data.slice();
		padImage(image, mask, 8, 'data');
		for (let i = 0; i < mask.length; i++)
			if (mask[i] === 1)
				expect([...image.data.subarray(i * 4, i * 4 + 4)]).toEqual([
					...before.subarray(i * 4, i * 4 + 4),
				]);
	});

	it('gives the same bytes every time', () => {
		const a = islandImage(mask, width, [120, 60, 220, 255]);
		const b = islandImage(mask, width, [120, 60, 220, 255]);
		padImage(a, mask, 3, 'color');
		padImage(b, mask, 3, 'color');
		expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
	});

	it('gives a normal map unit normals in the gutter', () => {
		const image = islandImage(mask, width, [128, 128, 255, 255]);
		padImage(image, mask, 1, 'normal');
		for (let i = 0; i < mask.length; i++) {
			const n = [0, 1, 2].map((c) => image.data[i * 4 + c]! / 127.5 - 1);
			expect(Math.hypot(...n)).toBeCloseTo(1, 1);
		}
	});

	it('gives the dark texels that an island partly covers its colors, and then fills nothing more', () => {
		// A triangle across a 16 x 16 image, baked as a renderer that writes only the texels whose
		// centers it covers: the texels that its slanted edge crosses stay black. Its colors change
		// across it, so the order in which the fill takes its sources changes the gutter's colors.
		const side = 16;
		const coverage = [group([0.1, 0.1, 0.9, 0.1, 0.1, 0.9], WRAP.clamp)];
		const centers = centerMask(coverage, side, side);
		const image = islandImage(centers, side, [0, 0, 0, 255]);
		for (let t = 0; t < centers.length; t++)
			if (centers[t] === 1) image.data.set([60 + 12 * (t % side), 60 + 12 * (t >> 4), 90], t * 4);
		const masks = islandMasks(coverage, image);
		const partial = [...(masks.first ?? [])].flatMap((v, t) => (v === 1 ? [t] : []));
		expect(partial.length).toBeGreaterThan(10);
		padIslands(image, masks, 4, 'color');
		for (const t of partial)
			for (let c = 0; c < 3; c++) expect(image.data[t * 4 + c]).toBeGreaterThanOrEqual(60);
		const once = image.data.slice();
		const again = islandMasks(coverage, image);
		expect(again.first?.includes(1)).toBe(false);
		padIslands(image, again, 4, 'color');
		expect(Buffer.from(image.data).equals(Buffer.from(once))).toBe(true);
	});

	it('gives the dark texels that an island partly covers the colors of its covered texels alone', () => {
		// The same triangle on a near-black background, in one color. Every second texel that its
		// slanted edge crosses holds a bright red that the renderer blended there, so it stays a
		// source of the gutter's fill, but the dark texels beside it take the island's color.
		const side = 16;
		const coverage = [group([0.1, 0.1, 0.9, 0.1, 0.1, 0.9], WRAP.clamp)];
		const centers = centerMask(coverage, side, side);
		const image = islandImage(centers, side, [60, 120, 90, 255]);
		for (let t = 0; t < centers.length; t++)
			if (centers[t] === 0) image.data.set([12, 12, 12, 255], t * 4);
		const crossed = [...(islandMasks(coverage, image).first ?? [])].flatMap((v, t) =>
			v === 1 ? [t] : [],
		);
		expect(crossed.length).toBeGreaterThan(10);
		const bright = crossed.filter((_, k) => k % 2 === 0);
		for (const t of bright) image.data.set([250, 10, 10, 255], t * 4);
		const masks = islandMasks(coverage, image);
		const partial = [...(masks.first ?? [])].flatMap((v, t) => (v === 1 ? [t] : []));
		expect(partial).toEqual(crossed.filter((_, k) => k % 2 === 1));
		padIslands(image, masks, 4, 'data');
		for (const t of partial)
			expect([...image.data.subarray(t * 4, t * 4 + 4)]).toEqual([60, 120, 90, 255]);
		const once = image.data.slice();
		padIslands(image, islandMasks(coverage, image), 4, 'data');
		expect(Buffer.from(image.data).equals(Buffer.from(once))).toBe(true);
	});

	it('fills the partly covered dark texels of a color map as the whole fill would', () => {
		const side = 16;
		const coverage = [group([0.1, 0.1, 0.9, 0.1, 0.1, 0.9], WRAP.clamp)];
		const centers = centerMask(coverage, side, side);
		const image = islandImage(centers, side, [0, 0, 0, 255]);
		for (let t = 0; t < centers.length; t++)
			if (centers[t] === 1) image.data.set([60 + 12 * (t % side), 60 + 12 * (t >> 4), 90], t * 4);
		const masks = islandMasks(coverage, image);
		const own = masks.islands.map((island, t) => island & (masks.mask[t] ?? 0));
		const whole = { ...image, data: image.data.slice() };
		padImage(whole, own, 4, 'color');
		padIslands(image, masks, 4, 'color');
		const partial = [...(masks.first ?? [])].flatMap((v, t) => (v === 1 ? [t] : []));
		expect(partial.length).toBeGreaterThan(10);
		for (const t of partial)
			expect([...image.data.subarray(t * 4, t * 4 + 4)]).toEqual([
				...whole.data.subarray(t * 4, t * 4 + 4),
			]);
	});

	it('makes the same choices on its own output beside texels whose centers a slit leaves out', () => {
		// Two rectangles with a slit between them that runs through the centers of one column. The
		// triangles cover every corner of that column's texels but none of their centers. The left
		// rectangle is dark and the right one bright, so the fill gives the black column a bright
		// color. The dark edge texels beside the column stay sources of the second fill too.
		const side = 16;
		const quad = (left: number, right: number) => {
			const [u0, u1, v0, v1] = [left / side, right / side, 2.4 / side, 12.6 / side];
			return [u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1];
		};
		const coverage = [group([...quad(2, 6.4), ...quad(6.6, 12)], WRAP.clamp)];
		const centers = centerMask(coverage, side, side);
		const image = islandImage(centers, side, [200, 200, 200, 255]);
		for (let t = 0; t < centers.length; t++)
			if (centers[t] === 1 && t % side < 6) image.data.set([12, 12, 12, 255], t * 4);
		const masks = islandMasks(coverage, image);
		const slit = Array.from({ length: 9 }, (_, k) => (k + 3) * side + 6);
		for (const t of slit) expect([masks.islands[t], masks.first?.[t]]).toEqual([0, 1]);
		padIslands(image, masks, 4, 'data');
		for (const t of slit) expect(image.data[t * 4]).toBeGreaterThan(DARK_LIMIT.png);
		const once = image.data.slice();
		padIslands(image, islandMasks(coverage, image), 4, 'data');
		expect(Buffer.from(image.data).equals(Buffer.from(once))).toBe(true);
	});

	it("counts a texel as dark up to its format's dark limit, which is at most the format's noise", () => {
		expect(DARK_LIMIT).toEqual({ png: 16, jpeg: 24, etc1s: 40, uastc: 24 });
		const side = 16;
		const coverage = [group([0.1, 0.1, 0.9, 0.1, 0.1, 0.9], WRAP.clamp)];
		const centers = centerMask(coverage, side, side);
		const crossed = (format: ImageFormat, value: number) => {
			const image = islandImage(centers, side, [200, 150, 90, 255]);
			for (let t = 0; t < centers.length; t++)
				if (centers[t] === 0) image.data.set([value, value, value, 255], t * 4);
			return [...(islandMasks(coverage, image, format).first ?? [])].filter((v) => v === 1).length;
		};
		for (const format of Object.keys(DARK_LIMIT) as ImageFormat[]) {
			expect(DARK_LIMIT[format]).toBeLessThanOrEqual(ENCODE_NOISE[format]);
			expect(crossed(format, DARK_LIMIT[format])).toBeGreaterThan(10);
			expect(crossed(format, DARK_LIMIT[format] + 1)).toBe(0);
		}
	});

	it('leaves an image with no island as it is, with no gutter to report', () => {
		const empty = new Uint8Array(16);
		const image = islandImage(empty, 4, [0, 0, 0, 255]);
		expect(padImage(image, empty, 8, 'data')).toBeNull();
		expect(image.data.every((v, i) => (i % 4 === 3 ? v === 255 : v === 0))).toBe(true);
	});
});

describe('the test for a gutter that the fill changes', () => {
	const mask = new Uint8Array(100);
	mask.fill(1, 0, 50);
	const image = (gutter: number[]) => {
		const data = new Uint8Array(400);
		for (let i = 0; i < 100; i++) data.set(i < 50 ? [180, 120, 60, 255] : gutter, i * 4);
		return data;
	};

	it("counts a black gutter that takes the islands' colors", () => {
		const before = image([0, 0, 0, 255]);
		expect(gutterChanged(before, image([180, 120, 60, 255]), mask, 10)).toBe(true);
	});

	it('counts a dark outline one texel wide around the islands, though the rest was filled', () => {
		const width = 200;
		const outlined = new Uint8Array(width * 10);
		outlined.fill(1);
		const before = new Uint8Array(width * 10 * 4);
		const after = new Uint8Array(width * 10 * 4);
		for (let i = 0; i < width * 10; i++) {
			const x = i % width;
			if (x >= 5) outlined[i] = 0;
			before.set(x === 5 ? [0, 0, 0, 255] : [180, 120, 60, 255], i * 4);
			after.set([180, 120, 60, 255], i * 4);
		}
		expect(gutterChanged(before, after, outlined, width)).toBe(true);
	});

	it('does not count a gutter that a fill made before, moved a little by compression', () => {
		const before = image([170, 128, 52, 255]);
		expect(gutterChanged(before, image([180, 120, 60, 255]), mask, 10)).toBe(false);
	});
});

describe('the triangles that read a texture', () => {
	/** A document with one textured material, and a primitive of a mode with the given corners. */
	function scene(uvs: number[], mode = 4, set = 0) {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const texture = doc.createTexture('t').setImage(new Uint8Array(8)).setMimeType('image/png');
		const material = doc.createMaterial('m').setBaseColorTexture(texture);
		material.getBaseColorTextureInfo()?.setTexCoord(set);
		const accessor = (type: 'VEC2' | 'VEC3', array: Float32Array<ArrayBuffer>) =>
			doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
		const primitive = doc
			.createPrimitive()
			.setMode(mode as ReturnType<Primitive['getMode']>)
			.setAttribute('POSITION', accessor('VEC3', new Float32Array((uvs.length / 2) * 3)))
			.setAttribute(`TEXCOORD_${set}`, accessor('VEC2', Float32Array.from(uvs)))
			.setMaterial(material);
		doc.createMesh().addPrimitive(primitive);
		return { doc, texture, material, primitive };
	}
	const uvsOf = (doc: Document) => [...textureCoverage(doc).values()].flat().map((g) => [...g.uvs]);

	it("reads the slot's texture coordinate set", () => {
		const { doc } = scene([0, 0, 0.5, 0, 0, 0.5], 4, 1);
		expect(uvsOf(doc)).toEqual([[0, 0, 0.5, 0, 0, 0.5]]);
	});

	it('applies the texture transform as the engine does: rotate, then scale, then offset', () => {
		const { doc, material } = scene([1, 0, 0, 1, 0, 0]);
		const transform = doc
			.createExtension(KHRTextureTransform)
			.createTransform()
			.setRotation(Math.PI / 2)
			.setScale([2, 0.5])
			.setOffset([0.1, 0.2]);
		material.getBaseColorTextureInfo()?.setExtension('KHR_texture_transform', transform);
		const [uvs] = uvsOf(doc);
		// (1, 0) rotates to (0, -1), scales to (0, -0.5) and moves to (0.1, -0.3).
		expect(uvs?.slice(0, 4).map((v) => Number(v.toFixed(5)))).toEqual([0.1, -0.3, 2.1, 0.2]);
	});

	it('turns strips into triangles, and points into triangles whose corners meet', () => {
		const strip = scene([0, 0, 1, 0, 0, 1, 1, 1], 5);
		expect(uvsOf(strip.doc)[0]).toHaveLength(12);
		const points = scene([0.25, 0.5, 0.75, 0.5], 0);
		expect(uvsOf(points.doc)).toEqual([
			[0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5],
		]);
	});

	it('keeps each large triangle once, in memory that worker threads share', () => {
		const wall = [0, 0, 1, 0, 0, 1];
		const small = [0, 0, 0.01, 0, 0, 0.01];
		const { doc } = scene([...wall, ...wall, ...small, ...small]);
		const [group] = [...textureCoverage(doc).values()].flat();
		expect([...(group?.uvs ?? [])]).toEqual(
			[...wall, ...small, ...small].map((v) => Math.fround(v)),
		);
		expect(group?.uvs.buffer).toBeInstanceOf(SharedArrayBuffer);
	});

	it('shares one triangle array between the maps of a material that read them alike', () => {
		const { doc, material } = scene([0, 0, 0.5, 0, 0, 0.5]);
		const normal = doc.createTexture('n').setImage(new Uint8Array(8)).setMimeType('image/png');
		material.setNormalTexture(normal);
		const coverage = textureCoverage(doc);
		const [base] = coverage.get(material.getBaseColorTexture()!) ?? [];
		const [bumps] = coverage.get(normal) ?? [];
		expect(base?.uvs).toBe(bumps?.uvs as Float32Array);
	});

	it('reads the primitives that draw a material only as one of their variants', () => {
		const { doc, primitive } = scene([0, 0, 0.5, 0, 0, 0.5]);
		const other = doc.createTexture('o').setImage(new Uint8Array(8)).setMimeType('image/png');
		const variantMaterial = doc.createMaterial('variant').setBaseColorTexture(other);
		const variants = doc.createExtension(KHRMaterialsVariants);
		const mapping = variants
			.createMapping()
			.setMaterial(variantMaterial)
			.addVariant(variants.createVariant('red'));
		primitive.setExtension(
			'KHR_materials_variants',
			variants.createMappingList().addMapping(mapping),
		);
		expect([...(textureCoverage(doc).get(other)?.[0]?.uvs ?? [])]).toEqual([0, 0, 0.5, 0, 0, 0.5]);
	});
});

describe('the island-only shrink', () => {
	it('mixes only island texels, and marks each texel with an island texel under it', () => {
		// An 8 x 8 image whose left half is a red island on a black gutter.
		const mask = new Uint8Array(64);
		for (let i = 0; i < 64; i++) if (i % 8 < 4) mask[i] = 1;
		const image = islandImage(mask, 8, [200, 40, 40, 255]);
		const shrunk = resizeIslands(image, mask, 4, 4, true);
		expect(rows(shrunk.mask, 4)).toEqual(Array(4).fill('1110'));
		for (let i = 0; i < 16; i++)
			if (shrunk.mask[i] === 1)
				expect([...shrunk.image.data.subarray(i * 4, i * 4 + 4)]).toEqual([200, 40, 40, 255]);
	});
});

describe('the mark of a padded KTX2 file', () => {
	const pixels = islandImage(new Uint8Array(64 * 64).fill(1), 64, [180, 90, 30, 255]);

	for (const codec of ['etc1s', 'uastc'] as const)
		it(`adds a key-value entry to a ${codec} file and keeps its texels`, async () => {
			const ktx2 = await encodePixels(pixels, 'color', codec);
			const marked = withKeyValue(ktx2, 'null3d.texturePadding', '8');
			expect(keyValue(marked, 'null3d.texturePadding')).toBe('8');
			expect(keyValue(marked, 'KTXwriter')).toBe(keyValue(ktx2, 'KTXwriter'));
			for (const level of [0, 6]) {
				const [a, b] = await Promise.all([
					transcodeLevel(ktx2, level),
					transcodeLevel(marked, level),
				]);
				expect(Buffer.from(b.out).equals(Buffer.from(a.out))).toBe(true);
			}
			// The data after the entries starts at the first place the format allows.
			const view = new DataView(marked.buffer, marked.byteOffset, marked.byteLength);
			const kvdEnd = view.getUint32(56, true) + view.getUint32(60, true);
			const sgdLength = Number(view.getBigUint64(72, true));
			const levels = Array.from({ length: view.getUint32(40, true) }, (_, l) =>
				Number(view.getBigUint64(80 + l * 24, true)),
			);
			const align = sgdLength > 0 ? 8 : view.getUint32(44, true) !== 0 ? 1 : 16;
			const next = sgdLength > 0 ? Number(view.getBigUint64(64, true)) : Math.min(...levels);
			expect(next).toBe(Math.ceil(kvdEnd / align) * align);
			expect(
				keyValue(withKeyValue(marked, 'null3d.texturePadding', '4'), 'null3d.texturePadding'),
			).toBe('4');
		});
});

describe('the ring that a padding mark gives', () => {
	it('takes whole numbers from 1 up, and nothing else', async () => {
		const ktx2 = await encodePixels(
			islandImage(new Uint8Array(16).fill(1), 4, [9, 9, 9, 255]),
			'data',
			'etc1s',
		);
		expect(paddingMark(ktx2)).toBe(0);
		for (const [value, ring] of [
			['8', 8],
			['12', 12],
			['0', 0],
			['08', 0],
			['eight', 0],
			['-3', 0],
			['2.5', 0],
		] as const)
			expect(paddingMark(withKeyValue(ktx2, PADDING_KEY, value))).toBe(ring);
	});
});
