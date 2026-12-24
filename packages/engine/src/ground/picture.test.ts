import { describe, expect, test } from 'bun:test';
import type { Texture } from '../scene/textures';
import { type GroundPictureOptions, groundPicture, pictureTexels } from './picture';

const maps = { color: { depth: 2 } as Texture };
const flat: GroundPictureOptions = { size: 10, height: () => 0, maps, layers: [{}, {}] };

/** The textures of a sketch, which keep what they were asked to make. */
function fakeTextures() {
	const made: { width: number; destroyed: boolean }[] = [];
	const textures = {
		maxSize: 64,
		fromData({ width }: { width: number }) {
			const entry = { width, destroyed: false, destroy: () => (entry.destroyed = true) };
			made.push(entry);
			return entry;
		},
	};
	return { context: { textures } as never, made };
}

describe('pictureTexels', () => {
	test('samples the square from edge to edge, with heights from the middle of their range', () => {
		const { heights, base } = pictureTexels({ height: (x, z) => x + 10 * z }, 4, [1, 2], 3);
		// x runs from -1 to 3 and z from 0 to 4, so the heights run from -1 to 43.
		expect(base).toBe(21);
		const at = (column: number, row: number) => {
			const i = (row * 3 + column) * 4;
			return (heights[i] as number) + (heights[i + 1] as number) + base;
		};
		expect(at(0, 0)).toBe(-1);
		expect(at(2, 0)).toBe(3);
		expect(at(0, 2)).toBe(39);
		expect(at(2, 2)).toBe(43);
	});

	test('stores the shares of the layers after the first, and none where nothing has weight', () => {
		const { heights } = pictureTexels(
			{
				height: () => 0,
				weights: (x, _z, out) => {
					if (x < 0) return;
					out[0] = 1;
					out[1] = 2;
					out[3] = 1;
				},
			},
			2,
			[0, 0],
			2,
		);
		// The second layer of texels follows the four places of the first.
		expect([...heights.slice(16, 20)]).toEqual([0, 0, 0, 0]);
		expect([...heights.slice(20, 24)]).toEqual([0.5, 0, 0.25, 0]);
	});

	test('keeps a height far from the middle of the range to a millimeter in half floats', () => {
		const height = (x: number, z: number) => (x > 3 ? 400 : 0.137 * x + 0.071 * z);
		const { heights, base } = pictureTexels({ height }, 8, [0, 0], 9);
		const half = (value: number) => {
			// The nearest number with eleven significant bits.
			const step = 2 ** (Math.floor(Math.log2(Math.abs(value) || 1)) - 10);
			return Math.round(value / step) * step;
		};
		for (let row = 0; row < 9; row++)
			for (let column = 0; column < 9; column++) {
				const i = (row * 9 + column) * 4;
				const held = half(heights[i] as number) + half(heights[i + 1] as number) + base;
				expect(Math.abs(held - height(column - 4, row - 4))).toBeLessThan(0.001);
			}
	});

	test('stores the slope of the ground, also on the edges', () => {
		const { heights } = pictureTexels({ height: (x, z) => 0.5 * x - 2 * z }, 4, [0, 0], 3);
		for (let place = 0; place < 9; place++)
			expect([...heights.slice(place * 4 + 2, place * 4 + 4)]).toEqual([0.5, -2]);
	});

	test('stores how wet each place is, from none to all', () => {
		const wetness = (x: number) => (x < 0 ? -1 : 3);
		const { heights } = pictureTexels({ height: () => 0, wetness }, 2, [0, 0], 2);
		expect([heights[19], heights[23]]).toEqual([0, 1]);
	});

	test('stores half of the tint in sRGB, and white where the tint writes nothing', () => {
		const { tints } = pictureTexels(
			{
				height: () => 0,
				tint: (x, _z, out) => {
					if (x < 0) return;
					out[0] = 2;
					out[1] = 0;
					out[2] = 9;
					out[3] = 0.5;
				},
			},
			2,
			[0, 0],
			2,
		);
		// Half of 1 is 188 in sRGB.
		expect([...tints.slice(0, 4)]).toEqual([188, 188, 188, 255]);
		expect([...tints.slice(4, 8)]).toEqual([255, 0, 255, 128]);
	});

	test('names the place of a height that is not finite', () => {
		expect(() => pictureTexels({ height: (x) => 1 / (x + 1) }, 2, [0, 0], 2)).toThrow(
			'at x -1 and z -1',
		);
	});

	test('refuses weights, tints and wetness that are not finite', () => {
		const make = (options: object) => () =>
			pictureTexels({ height: () => 0, ...options }, 2, [0, 0], 2);
		const spoil = (_x: number, _z: number, out: number[]) => {
			out[1] = Number.NaN;
		};
		expect(make({ weights: spoil })).toThrow('the weight NaN');
		expect(make({ tint: spoil })).toThrow('the tint NaN');
		expect(make({ wetness: () => Number.NaN })).toThrow('the wetness NaN');
	});
});

describe('groundPicture', () => {
	test('gives coordinates that meet the first and the last sample on the edges', () => {
		const { context, made } = fakeTextures();
		const picture = groundPicture(context, { ...flat, center: [3, -4], resolution: 5 });
		const [offsetX, offsetZ, scaleX, scaleZ] = picture.uniforms.groundArea;
		// The middle of the first texel, and of the last one.
		expect((3 - 5) * scaleX + offsetX).toBeCloseTo(0.1, 9);
		expect((3 + 5) * scaleX + offsetX).toBeCloseTo(0.9, 9);
		expect((-4 - 5) * scaleZ + offsetZ).toBeCloseTo(0.1, 9);
		expect(picture.uniforms.groundBase).toBe(0);
		expect(made.map(({ width }) => width)).toEqual([5, 5]);
		picture.destroy();
		expect(made.every(({ destroyed }) => destroyed)).toBe(true);
	});

	test('refuses a ground without its maps, and says which maps to give', () => {
		const { context, made } = fakeTextures();
		expect(() => groundPicture(context, { ...flat, maps: undefined as never })).toThrow(
			"the ground's own tiled maps",
		);
		expect(made).toHaveLength(0);
	});

	test('refuses layers, sizes and resolutions that it cannot hold', () => {
		const { context } = fakeTextures();
		const make = (options: Partial<GroundPictureOptions>) => () =>
			groundPicture(context, { ...flat, ...options });
		expect(make({ layers: [] })).toThrow('got 0 layers');
		expect(make({ layers: [{}, {}, {}] })).toThrow('its maps hold 2');
		const surface = { depth: 1 } as Texture;
		expect(make({ maps: { ...maps, surface } })).toThrow('its surface maps hold 1');
		expect(make({ size: 0 })).toThrow('the size 0');
		expect(make({ resolution: 1 })).toThrow('the resolution 1');
		expect(make({ resolution: 65 })).toThrow('from 2 to 64');
	});
});
