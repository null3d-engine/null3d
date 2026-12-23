// The garden's finest cover: the sedge keeps to the banks, and the fallen leaves to the ground near
// their maple.
import { expect, test } from 'bun:test';
import { leafFall, scatterTexels, sedgeGrows } from './cover';
import { onTop, streamHalf, streamZ } from './land';
import { bare, placeValley } from './valley';

test('sedge grows in patches on both banks, never in the water or on bare ground', () => {
	const grown = { north: 0, south: 0, tried: 0 };
	for (let x = -19; x <= 19; x += 0.25)
		for (let z = streamZ(x) - 6; z <= streamZ(x) + 6; z += 0.25) {
			grown.tried++;
			if (!sedgeGrows(x, z)) continue;
			expect(Math.abs(z - streamZ(x))).toBeGreaterThan(streamHalf(x));
			expect(bare(x, z)).toBe(false);
			grown[z < streamZ(x) ? 'north' : 'south']++;
		}
	expect(grown.north).toBeGreaterThan(80);
	expect(grown.south).toBeGreaterThan(80);
	expect((grown.north + grown.south) / grown.tried).toBeLessThan(0.3);
});

test('every maple with leaves drops some, on dry ground on the cliff', () => {
	const { trees } = placeValley();
	const maples = trees.filter(({ kind, color }) => kind === 'maple' && color !== 'bare');
	const fallen = leafFall(trees);
	for (const { x, z } of fallen) {
		expect(onTop(x, z)).toBe(true);
		expect(Math.abs(z - streamZ(x))).toBeGreaterThan(streamHalf(x));
	}
	for (const maple of maples)
		expect(fallen.some(({ x, z }) => Math.hypot(x - maple.x, z - maple.z) < 5)).toBe(true);
	expect(fallen.length).toBeLessThan(150);
});

test('a scatter of leaves is clear at its edge, so its box never shows', () => {
	const texels = scatterTexels();
	const n = Math.sqrt(texels.length / 4);
	let covered = 0;
	for (let j = 0; j < n; j++)
		for (let i = 0; i < n; i++) {
			const alpha = texels[(j * n + i) * 4 + 3] as number;
			covered += alpha / 255;
			if (i === 0 || j === 0 || i === n - 1 || j === n - 1) expect(alpha).toBe(0);
		}
	expect(covered / (n * n)).toBeGreaterThan(0.12);
	expect(covered / (n * n)).toBeLessThan(0.6);
});
