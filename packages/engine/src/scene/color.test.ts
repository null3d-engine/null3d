import { describe, expect, it } from 'bun:test';
import { fromHex, fromHsl } from '../math/color';
import { UNBOUNDED } from '../math/hex';
import { create } from '../math/vec3';
import { BRIGHTEST, isComponent, linearColor, writeHexColor, writeLinearColor } from './color';

describe('linearColor', () => {
	it('reads hex strings, short hex strings and numbers alike, as sRGB', () => {
		const expected = fromHex(create(), 0x4a8cff);
		expect(linearColor('#4a8cff', 'test')).toEqual(expected);
		expect(linearColor('#4A8CFF', 'test')).toEqual(expected);
		expect(linearColor(0x4a8cff, 'test')).toEqual(expected);
		expect(linearColor('#48f', 'test')).toEqual(linearColor('#4488ff', 'test'));
	});

	it('reads three components as linear already, as three.js Color.setRGB does', () => {
		expect(linearColor([0.25, 0.5, 1], 'test')).toEqual([0.25, 0.5, 1]);
		const hsl = fromHsl(create(), 0.6, 0.7, 0.5);
		expect(linearColor([hsl[0], hsl[1], hsl[2]], 'test')).toEqual([hsl[0], hsl[1], hsl[2]]);
	});

	it('gives every 8-bit level the value of the sRGB curve, exactly', () => {
		for (let level = 0; level < 256; level++) {
			const hex = level * 0x010101;
			expect(linearColor(hex, 'test')).toEqual([...fromHex(create(), hex)]);
		}
	});

	it('writes into an array from a place, and leaves its other values', () => {
		const out = new Float64Array([9, 9, 9, 9, 9]);
		expect(writeLinearColor(out, 0x4a8cff, 'test', 1)).toBe(out);
		expect([...out]).toEqual([9, ...fromHex(create(), 0x4a8cff), 9]);
		writeLinearColor(out, [0.25, 0.5, 1], 'test', 2);
		expect([...out.subarray(2)]).toEqual([0.25, 0.5, 1]);
	});

	it('refuses other forms with E1204, naming the call', () => {
		const bad3 = [0, Number.NaN, 0];
		for (const bad of [
			'blue',
			'#12345',
			0x1000000,
			-1,
			1.5,
			[0, 0, 2],
			[0, 0],
			bad3,
			null,
		] as const)
			expect(() => linearColor(bad as never, 'setBackground')).toThrow(
				`E1204: setBackground() got the color ${JSON.stringify(bad)}.`,
			);
	});

	it('takes components up to the most that the caller gives, and states that range', () => {
		expect(linearColor([0.5, 1, 1.6], 'setFog', BRIGHTEST)).toEqual([0.5, 1, 1.6]);
		expect(linearColor([0, 0, BRIGHTEST], 'setFog', BRIGHTEST)).toEqual([0, 0, BRIGHTEST]);
		for (const bad of [BRIGHTEST + 1, -0.1, Number.NaN, Number.POSITIVE_INFINITY])
			expect(() => linearColor([0, bad, 0], 'setFog', BRIGHTEST)).toThrow(
				`Its linear components run from 0 to ${BRIGHTEST}.`,
			);
		expect(() => linearColor([0, 1.6, 0], 'setColor')).toThrow(
			'E1204: setColor() got the color [0,1.6,0]. Its linear components run from 0 to 1.',
		);
	});

	it('takes any component from 0 to the largest 32-bit float, and says so', () => {
		const largest = Math.fround(3.4e38);
		expect(linearColor([0.5, 1e30, largest], 'set', UNBOUNDED)).toEqual([0.5, 1e30, largest]);
		// A larger number is finite here but infinite in the 32-bit rows that carry it to the GPU.
		expect(Math.fround(1e39)).toBe(Number.POSITIVE_INFINITY);
		for (const bad of [-0.1, Number.NaN, Number.POSITIVE_INFINITY, 1e39])
			expect(() => linearColor([0, bad, 0], 'set', UNBOUNDED)).toThrow(
				'Its linear components run from 0 to the largest 32-bit float.',
			);
	});

	it('refuses a component that is not a number, which a comparison would convert', () => {
		for (const most of [1, BRIGHTEST, UNBOUNDED])
			for (const bad of [null, '0.5', true, [0.5]])
				expect(() => linearColor([0, bad, 0] as never, 'setFog', most)).toThrow('E1204');
	});
});

describe('isComponent', () => {
	it('is true for a number from 0 to 1 alone', () => {
		for (const c of [0, 0.5, 1]) expect(isComponent(c)).toBe(true);
		for (const c of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, null, '0.5', true, [0.5]])
			expect(isComponent(c)).toBe(false);
	});
});

describe('writeHexColor', () => {
	it('reads a hex color as writeLinearColor does, and names no range for anything else', () => {
		const out = new Float64Array(4);
		expect([...writeHexColor(out, '#4a8cff', 'test', 1).subarray(1)]).toEqual([
			...fromHex(create(), 0x4a8cff),
		]);
		for (const bad of ['glow', -1, [0.5, 1, 2], null] as const) {
			let message = '';
			try {
				writeHexColor(out, bad as never, 'setUniform');
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message).toStartWith(`E1204: setUniform() got the color ${JSON.stringify(bad)}.`);
			expect(message).not.toContain('Its linear components');
		}
	});
});
