import { describe, expect, test } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import type { LightImagePixels } from '../scene/light-images';
import { readLampFile } from './lamp-file';

interface Sheet {
	head?: string;
	tilt?: string;
	/** Lamps, lumens, multiplier, vertical count, horizontal count, type, units and three sizes. */
	numbers?: string;
	factors?: string;
	vertical: number[];
	horizontal: number[];
	candela: (v: number, h: number) => number;
	tail?: string;
}

/** A lamp file's text for a lamp of `candela` at each angle in degrees. */
function sheet(s: Sheet): string {
	const { vertical, horizontal } = s;
	return [
		s.head ?? 'IESNA:LM-63-2002\n[TEST] own\n[MANUFAC] none',
		s.tilt ?? 'TILT=NONE',
		s.numbers ?? `1 -1 1 ${vertical.length} ${horizontal.length} 1 2 0 0 0`,
		s.factors ?? '1 1 50',
		vertical.join(' '),
		horizontal.join(' '),
		...horizontal.map((h) => vertical.map((v) => s.candela(v, h).toFixed(4)).join(' ')),
		s.tail ?? '',
	].join('\r\n');
}

const steps = (from: number, to: number, step: number) =>
	Array.from({ length: Math.round((to - from) / step) + 1 }, (_, k) => from + k * step);
const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);

/** A round lamp that shines evenly downward. */
const EVEN: Sheet = { vertical: [0, 45, 90], horizontal: [0], candela: () => 100 };

/** The red of `picture` between its pixels, at `x` and `y` from the top left. */
function between({ width, height, data }: LightImagePixels, x: number, y: number): number {
	const left = Math.min(Math.max(Math.floor(x), 0), width - 2);
	const top = Math.min(Math.max(Math.floor(y), 0), height - 2);
	const at = (i: number, j: number) => data[((top + j) * width + left + i) * 4] as number;
	const [a, b] = [x - left, y - top];
	return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b;
}

/**
 * The pattern at `v` degrees up from straight down and `h` degrees round, read as the lit shader
 * reads it for a light without a rotation.
 */
function seen(picture: LightImagePixels, v: number, h: number): number {
	const flat = Math.sin((v * Math.PI) / 180);
	const [ahead, down, right] = [flat * cos(h), cos(v), -flat * cos(h - 90)];
	const sum = Math.abs(ahead) + Math.abs(down) + Math.abs(right);
	let [x, y] = [ahead / sum, right / sum];
	if (down < 0)
		[x, y] = [(1 - Math.abs(y)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)];
	const last = picture.width - 1;
	return between(picture, ((x + 1) / 2) * last, ((1 - y) / 2) * last);
}

/** The sum of the pattern over the sphere, times `peak`: its lumens as a scene sees them. */
function lumensSeen(picture: LightImagePixels, peak: number): number {
	let sum = 0;
	const [rows, turns] = [720, 180];
	for (let j = 0; j < rows; j++) {
		const down = 1 - (2 * (j + 0.5)) / rows;
		const v = (Math.acos(down) * 180) / Math.PI;
		for (let i = 0; i < turns; i++) sum += seen(picture, v, ((i + 0.5) * 360) / turns);
	}
	return (sum * peak * 4 * Math.PI) / (rows * turns);
}

function refusal(text: string): string {
	try {
		readLampFile(text);
	} catch (error) {
		expect(error).toBeInstanceOf(EngineError);
		expect((error as EngineError).code).toBe('E1452');
		return (error as EngineError).message;
	}
	throw new Error('the reader took the file');
}

describe('reading a lamp file', () => {
	test('gives the peak and the lumens, with the factors applied', () => {
		const lamp = readLampFile(
			sheet({ ...EVEN, numbers: '1 800 2 3 1 1 1 0 0 0', factors: '0.5 3 50' }),
		);
		expect(lamp.peak).toBeCloseTo(300, 6);
		// An even half sphere of 300 candela.
		expect(lamp.lumens).toBeCloseTo(300 * 2 * Math.PI, 6);
	});

	test('leaves out the third factor of the newest edition, which names the kind of file', () => {
		const lamp = readLampFile(sheet({ ...EVEN, head: 'IES:LM-63-2019', factors: '1 1.1 50' }));
		expect(lamp.peak).toBeCloseTo(100, 6);
	});

	test('reads every edition, bytes, tilt factors, commas and lines that run on', () => {
		const heads = ['IES:LM-63-2019', 'IESNA:LM-63-1995', 'IESNA91', 'A street lamp of 1986'];
		for (const head of heads) expect(readLampFile(sheet({ ...EVEN, head })).peak).toBe(100);
		const bytes = new TextEncoder().encode(sheet(EVEN));
		expect(readLampFile(bytes).peak).toBe(100);
		expect(readLampFile(bytes.buffer as ArrayBuffer).peak).toBe(100);
		const tilted = sheet({ ...EVEN, tilt: 'TILT=INCLUDE\r\n1\r\n3\r\n0 45 90\r\n1 0.9 0.8' });
		expect(readLampFile(tilted).peak).toBe(100);
		expect(readLampFile(sheet({ ...EVEN, tilt: 'TILT=lamp.tlt' })).peak).toBe(100);
		// Free text of an old file may start with the same word.
		const labelled = sheet({
			...EVEN,
			head: 'A street lamp of 1986\r\nTILT = see the notes\r\n400 W lamp',
		});
		expect(readLampFile(labelled).peak).toBe(100);
		expect(readLampFile('TILT=NONE\n1,-1,1,2,1,1,2,\n0,0,0 1\n1 5 0\n90 0\n7\n7\x1a').peak).toBe(7);
	});

	test('refuses broken files with the reason', () => {
		const cases: [string, string][] = [
			['<!doctype html><title>404</title>', 'no TILT line'],
			[sheet({ ...EVEN, numbers: '1 -1 1 3 1 2 2 0 0 0' }), 'type B'],
			[sheet({ ...EVEN, numbers: '1 -1 1 3 1 3 2 0 0 0' }), 'type A'],
			[sheet({ ...EVEN, numbers: '1 -1 1 3 1 7 2 0 0 0' }), 'photometric type is 7'],
			[sheet({ ...EVEN, numbers: '1 -1 1 4 1 1 2 0 0 0' }), 'not in rising order'],
			[sheet({ ...EVEN, numbers: '1 -1 1 2 1 1 2 0 0 0' }), 'run from 90 to 90'],
			[sheet({ ...EVEN, numbers: '1 -1 1 1e9 1 1 2 0 0 0' }), 'it ends before'],
			[sheet({ ...EVEN, numbers: '1 -1 1 2.5 1 1 2 0 0 0' }), 'whole number'],
			[sheet({ ...EVEN, tail: '4 5' }), '2 too many'],
			[sheet({ ...EVEN, vertical: [0, 90, 45] }), '45 follows 90'],
			[sheet({ ...EVEN, vertical: [-90, 0, 90] }), 'vertical angle is -90'],
			[sheet({ ...EVEN, horizontal: [0, 45] }), 'run from 0 to 45'],
			[sheet({ ...EVEN, horizontal: [0, 50, 100, 150, 200] }), 'run from 0 to 200'],
			[sheet({ ...EVEN, horizontal: [0, 190] }), 'run from 0 to 190'],
			[sheet({ ...EVEN, horizontal: [0, 100, 270] }), 'run from 0 to 270'],
			[sheet({ ...EVEN, candela: () => 0 }), 'gives no light'],
			[sheet({ ...EVEN, candela: () => -5 }), 'must be 0 or more'],
			[sheet({ ...EVEN, candela: () => Number.NaN }), '"NaN", not a number'],
			[sheet({ ...EVEN, candela: () => Number.POSITIVE_INFINITY }), 'not a number'],
			[sheet(EVEN).slice(0, -12), 'it ends before'],
		];
		for (const [text, reason] of cases) expect(refusal(text)).toContain(reason);
	});

	test('reads a full turn that ends one step early, with a first or a last step of its own', () => {
		// The gap before 360 is 5 degrees: the first step of the one file, and the last of the other.
		for (const around of [
			[0, 5, ...steps(15, 355, 10)],
			[0, ...steps(10, 355, 5)],
		])
			expect(readLampFile(sheet({ ...EVEN, horizontal: around })).peak).toBe(100);
	});

	test('refuses a file of many TILT lines without reading its rest again for each', () => {
		const start = performance.now();
		expect(refusal('TILT=\n'.repeat(60_000))).toContain('TILT');
		// A few tens of milliseconds, where a second read for each line takes over a minute.
		expect(performance.now() - start).toBeLessThan(5000);
	});

	test('refuses a count that claims more values than the file holds before allocating them', () => {
		const rows = [
			'IESNA:LM-63-2002',
			'TILT=NONE',
			'1 -1 1 2 2 1 2 0 0 0',
			'1 1 50',
			'0 90',
			'0 90',
			'100',
		].join('\n');
		expect(refusal(rows)).toContain('the candela values its counts of angles give');
		const tilt = 'IESNA:LM-63-2002\nTILT=INCLUDE\n1\n3\n0 90\n1 1 50\n';
		expect(refusal(tilt)).toContain('the tilt angles its count gives');
	});
});

describe("a lamp's pattern in every direction", () => {
	/** A street lamp: it throws farthest along the road, at 90 and 270 degrees, and a little up. */
	const street = (v: number, h: number) =>
		(200 + 600 * cos(h - 90) ** 2) * Math.exp(-(((v - 55) / 30) ** 2)) + (v > 90 ? 20 : 5);

	test.each([
		['round', { vertical: steps(0, 180, 5), horizontal: [0], candela: (v) => 50 + 50 * cos(v) }],
		['narrow', { vertical: steps(0, 90, 1), horizontal: [0], candela: (v) => 900 * cos(v) ** 200 }],
		['street', { vertical: steps(0, 180, 5), horizontal: steps(0, 360, 15), candela: street }],
	] as [string, Sheet][])('keeps the peak and the lumens of a %s lamp', (_, lamp) => {
		const { peak, lumens, pattern } = readLampFile(sheet(lamp));
		expect(Math.abs(lumensSeen(pattern, peak) / lumens - 1)).toBeLessThan(0.02);
		let most = 0;
		for (let k = 0; k < pattern.data.length; k += 4)
			most = Math.max(most, pattern.data[k] as number);
		expect(most).toBeGreaterThan(0.97);
		expect(most).toBeLessThanOrEqual(1);
	});

	test('fills in the parts that a file leaves out as mirrored', () => {
		const even = (v: number, h: number) => 100 + 50 * cos(2 * h) * (v / 180);
		const whole = readLampFile(
			sheet({ vertical: steps(0, 180, 10), horizontal: steps(0, 360, 15), candela: even }),
		).pattern;
		for (const horizontal of [
			steps(0, 90, 15),
			steps(0, 180, 15),
			steps(90, 270, 15),
			steps(0, 345, 15),
		]) {
			const { pattern } = readLampFile(
				sheet({ vertical: steps(0, 180, 10), horizontal, candela: even }),
			);
			for (const v of [0, 40, 90, 130, 180])
				for (const h of [10, 100, 190, 280, 355])
					expect(seen(pattern, v, h)).toBeCloseTo(seen(whole, v, h), 2);
		}
	});

	test('starts its horizontal angles ahead and turns counterclockwise as seen from above', () => {
		const { pattern } = readLampFile(
			sheet({
				vertical: steps(0, 180, 10),
				horizontal: steps(0, 360, 10),
				candela: (_, h) => 100 + 100 * cos(h - 90),
			}),
		);
		expect(seen(pattern, 90, 90)).toBeGreaterThan(0.95);
		expect(seen(pattern, 90, 270)).toBeLessThan(0.05);
		expect(seen(pattern, 90, 0)).toBeCloseTo(0.5, 1);
	});

	test('holds one value on both sides of each fold, and straight up in all four corners', () => {
		const { pattern } = readLampFile(
			sheet({ vertical: steps(0, 180, 5), horizontal: steps(0, 360, 15), candela: street }),
		);
		const { width, data } = pattern;
		const last = width - 1;
		const at = (x: number, y: number) => data[(y * width + x) * 4] as number;
		for (let k = 0; k < width; k++) {
			for (const edge of [0, last]) {
				expect(at(edge, k)).toBeCloseTo(at(edge, last - k), 5);
				expect(at(k, edge)).toBeCloseTo(at(last - k, edge), 5);
			}
		}
		expect(at(0, 0)).toBeCloseTo(at(last, 0), 5);
		expect(at(0, 0)).toBeCloseTo(at(last, last), 5);
	});
});

describe('the picture for a spot light', () => {
	test("puts straight down in the middle and the cone's edge on the sides", () => {
		const lamp = readLampFile(
			sheet({ vertical: steps(0, 90, 5), horizontal: [0], candela: (v) => 90 - v }),
		);
		const picture = lamp.cone(Math.PI / 4);
		expect(between(picture, 63.5, 63.5)).toBeCloseTo(1, 1);
		// The side's middle lies 45 degrees from straight down, half of the lamp's way to dark.
		expect(between(picture, 127, 63.5)).toBeCloseTo(0.5, 1);
	});

	test('turns as the pattern does', () => {
		const lamp = readLampFile(
			sheet({
				vertical: steps(0, 90, 10),
				horizontal: steps(0, 360, 10),
				candela: (_, h) => 100 + 100 * cos(h - 90),
			}),
		);
		const picture = lamp.cone(0.8);
		expect(between(picture, 10, 63.5)).toBeGreaterThan(0.95);
		expect(between(picture, 117, 63.5)).toBeLessThan(0.05);
	});

	test('refuses an angle that a flat picture cannot hold', () => {
		const lamp = readLampFile(sheet(EVEN));
		for (const angle of [0, -1, Math.PI / 2, Number.NaN])
			expect(() => lamp.cone(angle)).toThrow('E1108');
	});
});
