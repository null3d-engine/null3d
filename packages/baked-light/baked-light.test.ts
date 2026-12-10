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
import { NEAR_BLACK_RADIANCE, nearBlack } from '@null3d/baked-light/stats';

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
