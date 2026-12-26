import { describe, expect, test } from 'bun:test';
import { COLUMNS, columnMeans, strongestLine } from './row-lines.ts';

/** The picture's rows, and the rows where a line may start. */
const ROWS = 200;
const [FROM, TO] = [80, 114];

/**
 * A sky that fades down to far heaps of cloud without a line. Each heap starts at its own row and
 * slopes by its own amount. The steepest changes by more than two levels over two rows.
 */
const clouds = Array.from({ length: ROWS }, (_, y) =>
	Float64Array.from({ length: COLUMNS }, (_, column) => {
		const sky = 62 + 40 * Math.exp(-y / 70);
		const heap = Math.max(0, y - 70 - ((column * 7) % 16) * 3);
		return sky - Math.min(heap * (0.5 + ((column * 5) % 8) / 8), 24);
	}),
);

const edge = (rows: number) => (y: number) => Math.min(1, Math.max(0, (y + 1) / rows));
const line = (rows: number) => (y: number) => (y >= 0 && y < rows ? 1 : 0);
const stripes = (count: number) => (y: number) => (y >= 0 && y < 6 * count && y % 6 < 3 ? 1 : 0);
const glow = (spread: number) => (y: number) => Math.exp(-((y / spread) ** 2) / 2);

/**
 * The clouds with a line of a shape and a strength in levels, brighter or darker, from a row on,
 * over a number of columns.
 */
const withLine = (shape: (y: number) => number, levels: number, from: number, columns: number) =>
	clouds.map((row, y) =>
		row.map((v, column) => (column < columns ? v + levels * shape(y - from) : v)),
	);

/** The weakest that a line of a shape and a strength shows, over all its rows and both signs. */
function weakest(shape: (y: number) => number, levels: number, columns: number): number {
	let share = Number.POSITIVE_INFINITY;
	for (let from = FROM; from < TO; from += 3)
		for (const signed of [levels, -levels]) {
			const means = withLine(shape, signed, from, columns);
			share = Math.min(share, strongestLine(means, FROM, TO).share);
		}
	return share;
}

describe('the lines across a picture', () => {
	test('sloping clouds show none', () => {
		expect(strongestLine(clouds, FROM, TO).share).toBeLessThan(0.7);
	});
	test('a straight slope counts as nothing', () => {
		const slope = Array.from({ length: ROWS }, (_, y) => new Float64Array(COLUMNS).fill(250 - y));
		expect(strongestLine(slope, FROM, TO).share).toBeCloseTo(0, 6);
	});
	// The levels from which each line shows across the picture, and across half of it.
	for (const [name, shape, across, half] of [
		['a sharp edge', edge(1), 1.5, 2.5],
		['an edge over 4 rows', edge(4), 3.5, 10],
		['an edge over 8 rows', edge(8), 5, 15],
		['an edge over 12 rows', edge(12), 7.5, 22],
		['an edge over 16 rows', edge(16), 10, 28],
		['an edge over 24 rows', edge(24), 15, 44],
		['a line of one row', line(1), 1.2, 1.5],
		['a line of 2 rows', line(2), 1.2, 2],
		['a line of 4 rows', line(4), 1.3, 2.5],
		['a line of 6 rows', line(6), 1.3, 2.5],
		['a line of 12 rows', line(12), 1.3, 2.5],
		['three stripes', stripes(3), 1.3, 2],
		['six stripes', stripes(6), 1.3, 2],
		['a glow of 4 rows', glow(4), 3.5, 9],
		['a glow of 6 rows', glow(6), 5, 13],
		['a glow of 8 rows', glow(8), 7, 22],
	] as const)
		test(`${name} shows`, () => {
			expect(weakest(shape, across, COLUMNS), 'across the picture').toBeGreaterThanOrEqual(1);
			expect(weakest(shape, half, COLUMNS / 2), 'across half of it').toBeGreaterThanOrEqual(1);
		});
	test('a picture without rows for the widest band is refused', () => {
		expect(() => strongestLine(clouds, 10, 20)).toThrow('Too few rows');
	});
	test('the columns hold the mean brightness of their pixels', () => {
		const pixels = new Uint8Array(4 * 2 * COLUMNS * 2).fill(100);
		pixels.fill(200, 0, 4);
		const [first, second] = columnMeans(pixels, 2 * COLUMNS);
		expect(first?.[0]).toBeCloseTo(150);
		expect(first?.[1]).toBeCloseTo(100);
		expect(second?.[0]).toBeCloseTo(100);
	});
});
