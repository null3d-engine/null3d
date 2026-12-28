import { describe, expect, it } from 'bun:test';
import type { RgbaImage } from '../../bench/lib/parity.ts';
import {
	differenceOf,
	type TierDifference,
	tierDifferenceProblems,
	tierDifferences,
} from './tier-differences.ts';

/** A picture of 1,000 grey pixels, of which the first `white` are white. */
function picture(white: number): RgbaImage {
	const data = new Uint8Array(4000).fill(100);
	data.fill(255, 0, white * 4);
	return { width: 1000, height: 1, data };
}

/** The software GPU's and the real GPU's pictures of one test, by tier, as counts of white pixels. */
const files = (
	software: Readonly<Record<string, number>>,
	real: Readonly<Record<string, number>>,
	test = 'sky',
) =>
	new Map<string, RgbaImage>([
		...Object.entries(software).map(
			([tier, n]) => [`chromium-swiftshader/${tier}/${test}.png`, picture(n)] as const,
		),
		...Object.entries(real).map(
			([tier, n]) => [`chrome-real-gpu/${tier}/${test}.png`, picture(n)] as const,
		),
	]);

const problems = (
	pictures: ReadonlyMap<string, RgbaImage>,
	known: readonly TierDifference[] = [],
	lighter: readonly string[] = [],
) =>
	tierDifferenceProblems(
		[...pictures.keys()],
		(file) => pictures.get(file),
		new Set(lighter),
		known,
	);

describe('the difference of two pictures', () => {
	it('counts a pixel that moves more than 25 levels in some color channel', () => {
		const moved = picture(0);
		moved.data[1] = 125;
		expect(differenceOf(picture(0), moved).percent).toBe(0);
		moved.data[1] = 126;
		expect(differenceOf(picture(0), moved).percent).toBeCloseTo(0.1);
		// Alpha is no color, and pictures of two sizes share no pixel.
		const clear = picture(0);
		clear.data[3] = 0;
		expect(differenceOf(picture(0), clear).percent).toBe(0);
		expect(differenceOf(picture(0), { ...picture(0), width: 500, height: 2 }).percent).toBe(100);
	});
});

describe('the check of the software references', () => {
	it('finds the local exposure fault, which 2.08% of WebGL2 pixels showed against 0.29% on a Mac', () => {
		const pictures = files({ webgpu: 0, webgl2: 21 }, { webgpu: 0, webgl2: 3 });
		expect(problems(pictures)).toEqual([
			expect.stringContaining(
				"chromium-swiftshader/webgpu/sky.png and chromium-swiftshader/webgl2/sky.png differ in 2.10% of their pixels, and the real GPU's pictures on those tiers in 0.30%",
			),
		]);
	});

	it('lets the tiers differ as far as they do on the real GPU, and half a point more', () => {
		expect(problems(files({ webgpu: 0, webgl2: 205 }, { webgpu: 0, webgl2: 200 }))).toEqual([]);
		expect(problems(files({ webgpu: 0, webgl2: 206 }, { webgpu: 0, webgl2: 200 }))).toHaveLength(1);
	});

	it('finds a small thing that one tier lacks, though it is a small share of the picture', () => {
		/** A grey picture of 320 x 320, with a white square of 20 x 20 or a white diagonal line. */
		const large = (shape: 'none' | 'square' | 'line'): RgbaImage => {
			const data = new Uint8Array(320 * 320 * 4).fill(100);
			for (let k = 0; k < 400; k++) {
				// The square's corner lies on no block's corner, so four blocks share it.
				const [x, y] = shape === 'square' ? [37 + (k % 20), 38 + Math.floor(k / 20)] : [k % 320, k];
				if (shape !== 'none' && y < 320) data.fill(255, (y * 320 + x) * 4, (y * 320 + x) * 4 + 3);
			}
			return { width: 320, height: 320, data };
		};
		const pair = (shape: 'none' | 'square' | 'line') =>
			new Map([
				['chromium-swiftshader/webgpu/sky.png', large('none')],
				['chromium-swiftshader/webgl2/sky.png', large(shape)],
				['chrome-real-gpu/webgpu/sky.png', large('none')],
				['chrome-real-gpu/webgl2/sky.png', large('none')],
			]);
		expect(problems(pair('square'))).toEqual([expect.stringContaining('of one block of 16 x 16')]);
		expect(problems(pair('line'))).toEqual([]);
		const known: TierDifference = { tests: ['sky'], atMost: 1, reason: 'measured' };
		expect(problems(pair('square'), [known])).toHaveLength(1);
		expect(problems(pair('square'), [{ ...known, blockAtMost: 256 }])).toEqual([]);
	});

	it('finds a patch that moves by few levels, in a pair of tiers and on one tier alone', () => {
		/** A dark picture of 32 x 32 whose first block of 16 x 16 is lighter by `levels`. */
		const dark = (levels: number): RgbaImage => {
			const data = new Uint8Array(32 * 32 * 4).fill(10);
			for (let y = 0; y < 16; y++) data.fill(10 + levels, y * 32 * 4, (y * 32 + 16) * 4);
			return { width: 32, height: 32, data };
		};
		const pair = (levels: number) =>
			new Map([
				['chromium-swiftshader/webgpu/sky.png', dark(0)],
				['chromium-swiftshader/webgl2/sky.png', dark(levels)],
				['chrome-real-gpu/webgpu/sky.png', dark(0)],
				['chrome-real-gpu/webgl2/sky.png', dark(0)],
			]);
		expect(problems(pair(12))).toEqual([]);
		expect(problems(pair(13))).toEqual([
			expect.stringContaining('differ by more than 12 levels in 256 pixels'),
		]);
		const alone = (levels: number) =>
			new Map([
				['chromium-swiftshader/webgpu/sky.png', dark(levels)],
				['chrome-real-gpu/webgpu/sky.png', dark(0)],
			]);
		expect(problems(alone(12))).toEqual([]);
		expect(problems(alone(13))).toEqual([
			expect.stringContaining('differs from chrome-real-gpu/webgpu/sky.png by more than 12 levels'),
		]);
	});

	it('compares every pair of tiers, and names both files of each', () => {
		const pictures = files(
			{ webgpu: 0, compat: 0, webgl2: 20 },
			{ webgpu: 0, compat: 0, webgl2: 0 },
		);
		const found = tierDifferences(['sky'], (file) => pictures.get(file), new Set());
		expect(found.map(({ files: pair }) => pair.map((file) => file.split('/')[1]))).toEqual([
			['webgpu', 'webgl2'],
			['compat', 'webgl2'],
		]);
	});

	it("holds a picture on one tier alone to the real GPU's, unless it draws a lighter scene", () => {
		const pictures = files({ webgl2: 11 }, { webgpu: 0, webgl2: 0 });
		expect(problems(pictures)).toEqual([
			expect.stringContaining('differs from chrome-real-gpu/webgl2/sky.png in 1.10%'),
		]);
		expect(problems(files({ webgl2: 10 }, { webgl2: 0 }))).toEqual([]);
		expect(problems(pictures, [], ['sky'])).toEqual([]);
	});

	it('leaves alone a picture with no partner in the real set', () => {
		expect(problems(files({ webgpu: 0, webgl2: 500 }, { webgpu: 0 }))).toEqual([]);
	});

	it('allows a recorded difference up to its bound, and fails a record that nothing needs', () => {
		const known = [{ tests: ['sky'], atMost: 2, reason: 'measured' }];
		const at = (white: number) =>
			problems(files({ webgpu: 0, webgl2: white }, { webgpu: 0, webgl2: 0 }), known);
		expect(at(20)).toEqual([]);
		expect(at(21)).toHaveLength(1);
		expect(at(0)).toEqual([expect.stringContaining('records sky')]);
	});
});
