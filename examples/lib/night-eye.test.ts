import { expect, test } from 'bun:test';
import { timeOfDay } from '@null3d/engine';
import { nightEyeTable, nightShare, nightSight } from './night-eye';

/** How far apart a color's brightest and darkest channels stand, as a share of the brightest. */
const colorful = (c: readonly number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c, 1e-9);

/** What the final pass reads for a display color from 0 to 255: the table's bytes, filtered. */
const TABLE = nightEyeTable();
const BYTES = Uint8Array.from(TABLE.data as Float32Array, (v) => Math.round(v * 255));
function drawn(r: number, g: number, b: number): [number, number, number] {
	const { size } = TABLE;
	const at = [r, g, b].map((v) => (v / 255) * (size - 1));
	const out: [number, number, number] = [0, 0, 0];
	for (let corner = 0; corner < 8; corner++) {
		let share = 1;
		let texel = 0;
		for (let c = 2; c >= 0; c--) {
			const up = (corner >> c) & 1;
			const low = Math.min(size - 2, Math.floor(at[c] as number));
			const part = (at[c] as number) - low;
			share *= up ? part : 1 - part;
			texel = texel * size + low + up;
		}
		for (let c = 0; c < 3; c++) out[c]! += share * (BYTES[texel * 3 + c] as number);
	}
	return out;
}

test('dim things lose red and lean to blue', () => {
	const [r, g, b] = nightSight(0.1, 0.1, 0.1);
	expect(b).toBeGreaterThan(g);
	expect(g).toBeGreaterThan(r);
	const roof = nightSight(0.14, 0.05, 0.04);
	expect(roof[0]).toBeLessThan(0.14 * 0.75);
	const leaf = nightSight(0.05, 0.12, 0.04);
	expect(colorful(leaf)).toBeLessThan(colorful([0.05, 0.12, 0.04]));
	expect(leaf[1]).toBeGreaterThan(roof[1]);
});

test('a lamp, a lit window and the moon keep their color to the last step of the display', () => {
	const LAMPS: [number, number, number][] = [
		[1, 0.72, 0.4],
		[0.8, 0.5, 0.25],
		[0.62, 0.44, 0.3],
		[1, 1, 1],
	];
	for (const lamp of LAMPS) {
		const seen = nightSight(...lamp);
		for (let c = 0; c < 3; c++)
			expect(Math.abs((seen[c] as number) - (lamp[c] as number))).toBeLessThan(0.5 / 255);
	}
});

test('the dim edge of lamplight stays warm, and red leaves and grass there still lose color', () => {
	// The warm light of a lantern and of a sodium lamp as they fade out over pale ground.
	for (const [r, g, b] of [
		[63, 48, 29],
		[39, 29, 16],
		[39, 24, 5],
	] as const) {
		const edge = drawn(r, g, b);
		expect(edge[0]).toBeGreaterThan(edge[1]);
		// The texels are close enough together to hold what the table is made from.
		const exact = nightSight(r / 255, g / 255, b / 255);
		for (let c = 0; c < 3; c++)
			expect(Math.abs((edge[c] as number) - 255 * (exact[c] as number))).toBeLessThan(4);
		expect(edge[0]).toBeGreaterThan(edge[2] * 1.6);
		expect(edge[0]).toBeGreaterThan(r * 0.93);
	}
	for (const [r, g, b] of [
		[85, 8, 15],
		[49, 6, 9],
	] as const)
		expect(drawn(r, g, b)[0]).toBeLessThan(r * 0.75);
	const grass = drawn(21, 37, 13);
	expect(colorful(grass)).toBeLessThan(0.75 * colorful([21, 37, 13]));
});

test('roof tiles lose most of their color by moonlight, and keep it under a lamp', () => {
	/** A display color as a scene that shows most of the table draws it. */
	const shown = (color: readonly [number, number, number]) => {
		const table = drawn(...color);
		return color.map((v, c) => v + 0.8 * ((table[c] as number) - v));
	};
	const near = (seen: readonly number[], wanted: readonly number[]) => {
		for (let c = 0; c < 3; c++)
			expect(Math.abs((seen[c] as number) - (wanted[c] as number))).toBeLessThan(2.5);
	};
	near(shown([60, 30, 22]), [44, 30, 32]);
	near(shown([39, 29, 16]), [38, 29, 19]);
	// The same tiles close to a lamp, where the light is strong enough for color.
	const LIT = [168, 92, 58] as const;
	near(shown(LIT), LIT);
});

test('black stays black, and a brighter gray never comes out darker', () => {
	expect(Math.max(...nightSight(0, 0, 0))).toBeLessThan(1e-3);
	let last = [0, 0, 0];
	for (let gray = 0; gray <= 1; gray += 1 / 255) {
		const now = nightSight(gray, gray, gray);
		for (let c = 0; c < 3; c++)
			expect(now[c] as number).toBeGreaterThanOrEqual((last[c] as number) - 1e-6);
		last = now;
	}
});

test('the table holds the shift in the order that the engine reads', () => {
	const { size, data } = nightEyeTable();
	expect(data.length).toBe(size ** 3 * 3);
	const [r, g, b] = [5, 2, 9];
	const at = (r + size * (g + size * b)) * 3;
	const wanted = nightSight(r / (size - 1), g / (size - 1), b / (size - 1));
	for (let c = 0; c < 3; c++) expect(data[at + c]).toBeCloseTo(wanted[c] as number, 6);
});

test('the shift waits for the light to leave the sky, then grows with no way back until dawn', () => {
	const share = (hours: number) =>
		nightShare(timeOfDay(hours, { model: 'physical' }).atmosphere.sunPosition[1] as number);
	for (let hours = 6; hours <= 18; hours += 0.25) expect(share(hours)).toBe(0);
	let last = 0;
	for (let hours = 18; hours <= 24; hours += 0.02) {
		const now = share(hours);
		expect(now).toBeGreaterThanOrEqual(last);
		expect(now - last).toBeLessThan(0.05);
		last = now;
	}
	expect(last).toBe(1);
});
