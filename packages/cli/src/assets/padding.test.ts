import { describe, expect, it } from 'bun:test';
import { type CoverageGroup, coverageMask, padImage, WRAP } from './padding.js';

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
		const gutter = padImage(image, mask, 2, false);
		expect(gutter).toBeCloseTo(1 - 128 / (width * width), 6);
		// The ring next to an island of one color is that color.
		expect([...image.data.subarray((4 * width + 10) * 4, (4 * width + 10) * 4 + 4)]).toEqual([
			200, 40, 40, 255,
		]);
		for (let i = 0; i < width * width; i++)
			expect(image.data[i * 4]! + image.data[i * 4 + 1]! + image.data[i * 4 + 2]!).toBeGreaterThan(
				200,
			);
	});

	it('leaves the islands as they were', () => {
		const image = islandImage(mask, width, [10, 220, 90, 255]);
		const before = image.data.slice();
		padImage(image, mask, 8, false);
		for (let i = 0; i < mask.length; i++)
			if (mask[i] === 1)
				expect([...image.data.subarray(i * 4, i * 4 + 4)]).toEqual([
					...before.subarray(i * 4, i * 4 + 4),
				]);
	});

	it('gives the same bytes every time', () => {
		const a = islandImage(mask, width, [120, 60, 220, 255]);
		const b = islandImage(mask, width, [120, 60, 220, 255]);
		padImage(a, mask, 3, false);
		padImage(b, mask, 3, false);
		expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
	});

	it('gives a normal map unit normals in the gutter', () => {
		const image = islandImage(mask, width, [128, 128, 255, 255]);
		padImage(image, mask, 1, true);
		for (let i = 0; i < mask.length; i++) {
			const n = [0, 1, 2].map((c) => image.data[i * 4 + c]! / 127.5 - 1);
			expect(Math.hypot(...n)).toBeCloseTo(1, 1);
		}
	});

	it('leaves an image with no island as it is', () => {
		const empty = new Uint8Array(16);
		const image = islandImage(empty, 4, [0, 0, 0, 255]);
		expect(padImage(image, empty, 8, false)).toBe(1);
		expect(image.data.every((v, i) => (i % 4 === 3 ? v === 255 : v === 0))).toBe(true);
	});
});
