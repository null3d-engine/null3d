// The figures that judge frames in a row: each names one fault, so each test plants one fault and
// checks that its figure alone moves.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type Gray, grayOf, lookOf, pictureOf, rowOf } from '../burst-look';

const [WIDTH, HEIGHT] = [24, 16];
/** Stripes 4 pixels wide that moved `shift` pixels to the right, from 100 to 100 + `contrast`. */
const stripes = (shift: number, contrast = 80, level = 0): Gray => ({
	width: WIDTH,
	height: HEIGHT,
	at: Float32Array.from({ length: WIDTH * HEIGHT }, (_, k) => {
		const on = Math.floor((((k % WIDTH) - shift + 40) % 8) / 4) === 1;
		return 100 + level + (on ? contrast : 0);
	}),
});

describe('the look of frames in a row', () => {
	const moving = [0, 1, 2, 3].map((shift) => stripes(shift));

	test('the reference beside itself has no fault', () => {
		expect(lookOf(moving, moving)).toEqual({ error: 0, sharp: 1, flicker: 0, smear: 0 });
	});

	test('a picture that stands while the reference moves smears', () => {
		const look = lookOf(
			[0, 0, 0, 0].map((shift) => stripes(shift)),
			moving,
		);
		expect(look.smear).toBeGreaterThan(10);
		expect(look.flicker).toBe(0);
	});

	test('a picture that changes while the reference stands flickers', () => {
		const still = [0, 0, 0].map((shift) => stripes(shift));
		const look = lookOf(
			[0, 6, 0].map((level) => stripes(0, 80, level)),
			still,
		);
		expect(look.flicker).toBeCloseTo(6, 4);
		expect(look.smear).toBe(0);
		expect(look.sharp).toBeCloseTo(1, 4);
	});

	test('half the contrast is half as sharp', () => {
		expect(lookOf([stripes(0, 40)], [stripes(0)]).sharp).toBeCloseTo(0.5, 4);
	});

	test('a block of pixels blends as light', () => {
		const data = new Uint8Array(2 * 2 * 4).fill(255, 0, 8);
		const { width, height, at } = grayOf(2, 2, data, 2);
		expect([width, height]).toEqual([1, 1]);
		// Half of the light of white is brighter than the middle of the scale.
		expect(at[0]).toBeCloseTo(255 * 0.5 ** (1 / 2.2), 2);
	});

	test('reads a picture without an alpha channel, as a browser saves it', () => {
		const chunk = (type: string, data: Uint8Array) => {
			const body = Buffer.concat([Buffer.from(type), data]);
			const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
			size.writeUInt32BE(data.length);
			sum.writeUInt32BE(Bun.hash.crc32(body));
			return Buffer.concat([size, body, sum]);
		};
		// Two pixels of RGB, black and white: 8 bits a channel, color type 2.
		const header = Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
		const folder = mkdtempSync(join(tmpdir(), 'burst-look-'));
		try {
			const file = join(folder, 'a-flown-1.png');
			writeFileSync(
				file,
				Buffer.concat([
					Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
					chunk('IHDR', header),
					chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0, 255, 255, 255]))),
					chunk('IEND', new Uint8Array()),
				]),
			);
			const { width, height, at } = pictureOf(file);
			expect([width, height]).toEqual([2, 1]);
			expect(at[0]).toBe(0);
			expect(at[1]).toBeCloseTo(255, 2);
		} finally {
			rmSync(folder, { recursive: true });
		}
	});

	test('a row reads its files by their number', () => {
		const files = ['a-flown-10.png', 'a-flown-2.png', 'a-held-1.png', 'a-flown-1.png', 'a.json'];
		expect(rowOf(files, 'flown')).toEqual(['a-flown-1.png', 'a-flown-2.png', 'a-flown-10.png']);
	});
});
