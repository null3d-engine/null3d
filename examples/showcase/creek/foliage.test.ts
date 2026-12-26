// The leaves' and the needles' pictures: each leaf keeps clear of the next cell, holds its veins and
// its relief, and the plain cell leaves a plant's own colors as they are.
import { expect, test } from 'bun:test';
import { coniferTexels, leafPlace, leafTexels } from './foliage';

const { color, relief } = leafTexels();
const needles = coniferTexels();
const SIDE = Math.sqrt(color.length / 4);
const CELL = SIDE / 2;
/** One channel of a picture at a texel. */
const at = (data: Uint8Array, x: number, y: number, channel: number) =>
	data[(y * SIDE + x) * 4 + channel] as number;

test('a shrub leaf stays inside its own cell', () => {
	for (const column of [0, 1])
		for (let k = 0; k < CELL; k++) {
			for (const x of [0, CELL - 1]) expect(at(color, column * CELL + x, k, 3)).toBe(0);
			for (const y of [0, CELL - 1]) expect(at(color, column * CELL + k, y, 3)).toBe(0);
		}
});

test('the plain cell is white, flat and solid', () => {
	const [u, v] = leafPlace('plain', 0.5, 0);
	const [x, y] = [Math.floor(u * SIDE), Math.floor(v * SIDE)];
	for (const channel of [0, 1, 2, 3]) expect(at(color, x, y, channel)).toBe(255);
	expect([0, 1, 2].map((channel) => at(relief, x, y, channel))).toEqual([128, 128, 255]);
});

test('a leaf is lighter along its midrib than beside it, and its relief tilts both ways', () => {
	for (const cell of ['shrub', 'worn', 'blade'] as const) {
		let [rib, blade] = [0, 0];
		for (let along = 0.2; along < 0.8; along += 0.02) {
			for (const [across, add] of [
				[0, true],
				[0.12, false],
			] as const) {
				const [u, v] = leafPlace(cell, along, across);
				const light = at(color, Math.floor(u * SIDE), Math.floor(v * SIDE), 1);
				if (add) rib += light;
				else blade += light;
			}
		}
		expect(rib).toBeGreaterThan(blade * 1.05);
	}
	const tilts = relief.filter((_, k) => k % 4 === 0);
	expect(tilts.some((tilt) => tilt < 100)).toBe(true);
	expect(tilts.some((tilt) => tilt > 156)).toBe(true);
});

test('the conifer keeps gaps between its needles in the three cells that its cards read', () => {
	for (const [column, row] of [
		[0, 0],
		[0, 1],
		[1, 1],
	] as const) {
		let solid = 0;
		for (let y = 0; y < CELL; y++)
			for (let x = 0; x < CELL; x++)
				if (at(needles, column * CELL + x, row * CELL + y, 3) > 127) solid++;
		const share = solid / CELL ** 2;
		expect(share).toBeGreaterThan(0.12);
		expect(share).toBeLessThan(0.35);
	}
});
