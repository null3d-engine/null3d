import { describe, expect, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import { type TerrainLayerMaps, type TerrainMapsOptions, terrainMaps } from './layer-maps';
import { LAYER_NAMES, layerTile } from './layer-samples';
import { patchTexels } from './patch-noise';

const SIZE = 32;

interface Packed {
	readonly depth: number;
	readonly colorSpace: string;
	readonly data: Uint8Array;
}

/** Packs maps and returns the texels that the two textures got. */
function pack(options: TerrainMapsOptions): { color: Packed; surface: Packed } {
	const made: Packed[] = [];
	const textures = {
		maxSize: 4096,
		fromData: (data: Packed) => {
			made.push(data);
			return {};
		},
	} as unknown as SketchContext['textures'];
	terrainMaps(textures, { size: SIZE, ...options });
	return { color: made[0] as Packed, surface: made[1] as Packed };
}

/** A gray map whose alpha holds a height. */
function map(height: (column: number, row: number) => number): Uint8Array {
	const data = new Uint8Array(SIZE * SIZE * 4).fill(128);
	for (let i = 0; i < SIZE * SIZE; i++) data[i * 4 + 3] = height(i % SIZE, Math.floor(i / SIZE));
	return data;
}

/** The four bytes of a texel of one layer. */
function texel(packed: Packed, layer: number, column: number, row: number): number[] {
	const at = (layer * SIZE * SIZE + row * SIZE + column) * 4;
	return Array.from(packed.data.subarray(at, at + 4));
}

describe('the packed maps', () => {
	test('hold one layer of texels for each layer of the ground', () => {
		const { color, surface } = pack({ layers: ['grass', 'rock', 'sand'] });
		expect(color.depth).toBe(3);
		expect(surface.data.length).toBe(SIZE * SIZE * 4 * 3);
		expect([color.colorSpace, surface.colorSpace]).toEqual(['srgb', 'linear']);
	});

	test('are a texture array for a ground of one layer too', () => {
		expect(pack({ layers: ['snow'] }).color.depth).toBe(2);
	});

	test('are the same for the same seed and differ for another', () => {
		const first = pack({ seed: 4 });
		expect(pack({ seed: 4 }).surface.data).toEqual(first.surface.data);
		expect(pack({ seed: 5 }).surface.data).not.toEqual(first.surface.data);
	});

	test('light a flat height as flat, open ground', () => {
		const { surface } = pack({ layers: [{ color: map(() => 90) }] });
		expect(texel(surface, 0, 7, 9)).toEqual([128, 128, 255, 255]);
	});

	test('tilt the normals away from a rise along each axis, across the edges too', () => {
		// One ridge along each axis, so the texels before it lean back and those after it forward.
		const across = pack({ layers: [{ color: map((x) => (x === 0 ? 255 : 0)), relief: 0.1 }] });
		expect(texel(across.surface, 0, SIZE - 1, 5)[0]).toBeLessThan(128);
		expect(texel(across.surface, 0, 1, 5)[0]).toBeGreaterThan(128);
		expect(texel(across.surface, 0, 1, 5)[1]).toBe(128);
		const along = pack({ layers: [{ color: map((_, y) => (y === 0 ? 255 : 0)), relief: 0.1 }] });
		expect(texel(along.surface, 0, 5, SIZE - 1)[1]).toBeLessThan(128);
		expect(texel(along.surface, 0, 5, 1)[1]).toBeGreaterThan(128);
	});

	test('darken a hollow and leave a rise open', () => {
		const { surface } = pack({
			layers: [
				{ color: map((x, y) => (x === 8 && y === 8 ? 0 : x === 20 && y === 20 ? 255 : 128)) },
			],
		});
		expect(texel(surface, 0, 8, 8)[3]).toBeLessThan(120);
		expect(texel(surface, 0, 20, 20)[3]).toBe(255);
	});

	test("take the caller's own maps where they are given", () => {
		const fill = (...bytes: number[]) =>
			Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, i) => bytes[i % 4] as number);
		const layer: TerrainLayerMaps = {
			color: fill(10, 20, 30, 255),
			height: fill(77, 0, 0, 255),
			normal: fill(140, 110, 250, 255),
			occlusionRoughness: fill(200, 150, 0, 255),
		};
		const { color, surface } = pack({ layers: ['soil', layer] });
		expect(texel(color, 1, 3, 3)).toEqual([10, 20, 30, 77]);
		expect(texel(surface, 1, 3, 3)).toEqual([140, 110, 150, 200]);
	});

	test('refuse what they cannot pack, and say how to fix it', () => {
		expect(() => pack({ layers: [] })).toThrow('one to four');
		expect(() => pack({ size: 3 })).toThrow('size 3');
		expect(() => pack({ layers: [{ color: new Uint8Array(16) }] })).toThrow('Set `size`');
		expect(() => pack({ layers: [{ color: map(() => 0), relief: -1 }] })).toThrow('relief -1');
		expect(() => pack({ layers: ['lava' as 'rock'] })).toThrow('grass, soil, rock');
	});
});

describe('the layers made in code', () => {
	for (const name of LAYER_NAMES)
		test(`${name} repeats without a seam and keeps its values in range`, () => {
			const size = 128;
			const { height, color, rough } = layerTile(name, size, 2);
			for (const values of [height, color, rough])
				expect(values.every((value) => value >= 0 && value <= 1.3)).toBe(true);
			// The steps across the tile's edges are no larger than those inside it.
			const stepAcross = (a: number, b: number, along: boolean) => {
				let sum = 0;
				for (let k = 0; k < size; k++)
					sum += Math.abs(
						(height[along ? k * size + a : a * size + k] as number) -
							(height[along ? k * size + b : b * size + k] as number),
					);
				return sum / size;
			};
			for (const along of [true, false]) {
				let inside = 0;
				for (let k = 0; k < size - 1; k++) inside = Math.max(inside, stepAcross(k, k + 1, along));
				expect(stepAcross(size - 1, 0, along)).toBeLessThanOrEqual(inside * 1.25);
			}
		});
});

test('each channel of the patch noise fills its range', () => {
	const data = patchTexels(1);
	for (let channel = 0; channel < 4; channel++) {
		let low = 255;
		let high = 0;
		for (let i = channel; i < data.length; i += 4) {
			low = Math.min(low, data[i] as number);
			high = Math.max(high, data[i] as number);
		}
		expect([low, high]).toEqual([0, 255]);
	}
});
