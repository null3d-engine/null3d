// The garden's finest cover: the sedge keeps to the banks, and the fallen leaves to the ground near
// their maple.
import { expect, test } from 'bun:test';
import {
	groundStones,
	laidOn,
	leafFall,
	lowGrassGrows,
	needleFall,
	needleTexels,
	scatterTexels,
	sedgeGrows,
	strayGravel,
} from './cover';
import { gardenPlaces } from './garden';
import { gravelPlace, islandDistance, onTop, streamHalf, streamZ } from './land';
import { anchorsOf, bare, placeValley } from './valley';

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

test('the low grass grows thick about the trees and the rocks, thin in the open, and never on bare ground', () => {
	const valley = placeValley();
	const grows = lowGrassGrows(valley);
	const anchors = anchorsOf(valley.trees, valley.plants);
	const seen = { near: { tried: 0, grown: 0 }, open: { tried: 0, grown: 0 } };
	for (let x = -27; x < 27; x += 0.3)
		for (let z = -27; z < 27; z += 0.3) {
			const grown = grows(x, z);
			if (!onTop(x, z) || bare(x, z)) {
				expect(grown).toBe(false);
				continue;
			}
			const gap = Math.min(...anchors.map((a) => Math.hypot(x - a.x, z - a.z) - a.r));
			if (gap < 0) expect(grown).toBe(false);
			if (gap < 0) continue;
			// Between the two the grass thins out.
			if (gap > 0.5 && gap < 1.5) continue;
			const place = seen[gap < 0.5 ? 'near' : 'open'];
			place.tried++;
			if (grown) place.grown++;
		}
	const near = seen.near.grown / seen.near.tried;
	const open = seen.open.grown / seen.open.tried;
	console.log(`the low grass covers ${near.toFixed(2)} near and ${open.toFixed(2)} in the open`);
	expect(near).toBeGreaterThan(2 * open);
	expect(open).toBeGreaterThan(0.02);
	expect(open).toBeLessThan(0.3);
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
	expect(fallen.length).toBeLessThan(220);
});

test('a scatter of leaves lies on its slope, whatever its turn', () => {
	for (const [x, z] of [
		[0, 0],
		[1.5, -0.4],
		[-0.3, 2],
	] as const)
		for (const turn of [0, 1, 4]) {
			const [qx, qy, qz, qw] = laidOn([x, z], turn) as [number, number, number, number];
			// The box's own +z axis, turned.
			const out = [2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy)];
			const steep = Math.hypot(1, x, z);
			expect(Math.hypot(qx, qy, qz, qw)).toBeCloseTo(1, 6);
			for (const [k, part] of [-x / steep, 1 / steep, -z / steep].entries())
				expect(out[k]).toBeCloseTo(part, 6);
		}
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

test('every pine lies in its own dry needles, and small stones lie where plants could grow', () => {
	const { trees } = placeValley();
	const fallen = needleFall(trees);
	for (const pine of trees.filter(({ kind }) => kind !== 'maple'))
		expect(fallen.some(({ x, z }) => Math.hypot(x - pine.x, z - pine.z) < 6)).toBe(true);
	expect(fallen.length).toBeLessThan(200);
	const texels = needleTexels();
	let covered = 0;
	for (let k = 3; k < texels.length; k += 4) if ((texels[k] as number) > 0) covered++;
	expect(covered / (texels.length / 4)).toBeGreaterThan(0.15);
	expect(covered / (texels.length / 4)).toBeLessThan(0.7);
	const stones = groundStones();
	expect(stones.length).toBeGreaterThan(150);
	for (const { x, z } of stones) expect(bare(x, z)).toBe(false);
});

test('the stray gravel lies close outside the raked garden, or against its boulders', () => {
	const { rocks, ring } = gardenPlaces();
	const against = (x: number, z: number) =>
		[...rocks, ...ring].some((r) => Math.hypot(x - r.x, z - r.z) < 1.2 * r.reach);
	const stones = strayGravel();
	expect(stones.length).toBeGreaterThan(1700);
	for (const { x, z } of stones) {
		if (against(x, z)) continue;
		const out = Math.max(gravelPlace(x, z).edge, -islandDistance(x, z));
		expect(out).toBeGreaterThan(-0.03);
		expect(out).toBeLessThan(1.5);
	}
});
