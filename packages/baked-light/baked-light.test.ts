// The shared baked-light contract: its four entry points, the near-black line that every reader
// uses, and a light map that goes through the payload reader and comes back as it was.
import { describe, expect, it } from 'bun:test';
import { halfToFloat, toHalfFloat } from '@null3d/baked-light/half-float';
import {
	BAKED_LIGHT_FORMAT,
	DEFAULT_LIGHT_MAP_PADDING,
	readLightMap,
	readLightMapPayloads,
	srgbLinearTable,
} from '@null3d/baked-light/payload';
import { needlePlacement } from '@null3d/baked-light/placement';
import {
	BYTE8_RADIANCE,
	NEAR_BLACK_RADIANCE,
	nearBlack,
	radianceStats,
} from '@null3d/baked-light/stats';

describe('the baked-light entry points', () => {
	it('reads a light map and its payload back as it was written', () => {
		const metadata = {
			format: 'null3d.baked-light',
			version: 2,
			kind: 'light-map',
			width: 2,
			height: 1,
			encoding: 'rgb8',
			scale: 1,
			radianceFile: 'radiance.bin',
		};
		const bytes = new Uint8Array([10, 20, 30, 40, 50, 60]);
		const file = readLightMap(JSON.stringify(metadata));
		expect(file.width).toBe(2);
		expect(file.height).toBe(1);
		expect(file.radianceFile).toBe('radiance.bin');
		const levels = readLightMapPayloads(file, bytes.buffer, undefined, undefined, 0);
		expect(Array.from(levels.radiance)).toEqual(Array.from(bytes));
		expect(levels.width).toBe(2);
		expect(levels.height).toBe(1);
	});

	it('gives the near-black line and judges a value against it', () => {
		const table = srgbLinearTable();
		expect(NEAR_BLACK_RADIANCE).toBeCloseTo(((table[7] as number) + (table[8] as number)) / 2, 12);
		expect(nearBlack(0.001, 0.001, 0.001)).toBe(true);
		expect(nearBlack(1, 1, 1)).toBe(false);
	});

	it('counts the texels at or below the byte-8 floor apart from the near-black ones', () => {
		// Byte 7 is near-black, byte 8 sits at the floor and byte 9 clears it.
		const radiance = {
			width: 4,
			height: 1,
			encoding: 'rgb8' as const,
			scale: 1,
			bytes: new Uint8Array([7, 7, 7, 8, 8, 8, 9, 9, 9, 200, 200, 200]),
		};
		expect(BYTE8_RADIANCE).toBeCloseTo(srgbLinearTable()[8] as number, 12);
		const stats = radianceStats(radiance);
		expect([stats.nearBlack, stats.dimmest]).toEqual([1, 2]);
		expect(stats.dimmestShare).toBe(0.5);
		// The scale multiplies both sides, so the count is of the stored step at any scale.
		expect(radianceStats({ ...radiance, scale: 4 }).dimmest).toBe(2);
		// At scale 0 every texel draws no light, so every texel is at the floor.
		const dark = radianceStats({ ...radiance, scale: 0 });
		expect(dark.dimmest).toBe(4);
		// A half-float page counts a negative texel and a stored step below byte 8, not a bright one.
		const halves = new Uint16Array(3 * 4);
		const values = [BYTE8_RADIANCE * 0.9, -0.02, 0.5];
		for (let texel = 0; texel < 3; texel++)
			for (let c = 0; c < 3; c++) halves[texel * 4 + c] = toHalfFloat(values[texel] as number);
		for (let texel = 0; texel < 3; texel++) halves[texel * 4 + 3] = toHalfFloat(1);
		const half = radianceStats({
			width: 3,
			height: 1,
			encoding: 'rgba16float',
			scale: 1,
			bytes: new Uint8Array(halves.buffer),
		});
		expect([half.nearBlack, half.dimmest]).toEqual([2, 2]);
	});

	it('converts a half float and back', () => {
		expect(halfToFloat(toHalfFloat(0.5))).toBe(0.5);
		expect(halfToFloat(toHalfFloat(-2))).toBe(-2);
	});

	it('places a Needle light map', () => {
		expect(needlePlacement({ scale: [2, 4], offset: [0.5, 0.25] })).toEqual({
			repeat: [2, 4],
			offset: [0.5, -3.25],
		});
	});

	it('names the format and the default padding', () => {
		expect(BAKED_LIGHT_FORMAT).toBe('null3d.baked-light');
		expect(DEFAULT_LIGHT_MAP_PADDING).toBe(8);
	});
});
