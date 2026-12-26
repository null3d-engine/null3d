// Every stone of the creek stands wholly on the cliff's top: no rock and no pebble may hang past the
// rim, where it would float in the air beside the walls.
import { expect, test } from 'bun:test';
import {
	bearingOf,
	groundHeight,
	LIPS,
	POOL,
	rimRadius,
	streamHalf,
	streamSlope,
	streamZ,
	WATER,
} from './land';
import { FOAM_ARM, foamArmFactor, lipStones, pebblePlaces, ROCK_REACH, rockPlaces } from './stones';

/** How far inside the rim a stone's edge keeps, at the least, in meters. */
const MARGIN = 0.05;

test('every rock and every pebble stands inside the rim, but for the stones on the lips', () => {
	const rocks = rockPlaces().filter(({ top }) => top === undefined);
	expect(rocks.length).toBeGreaterThan(100);
	for (const { x, z, size } of rocks)
		expect(Math.hypot(x, z) + size * ROCK_REACH + MARGIN, `a rock at ${x}, ${z}`).toBeLessThan(
			rimRadius(bearingOf(x, z)),
		);
	const pebbles = pebblePlaces(6000);
	expect(pebbles).toHaveLength(6000);
	for (const { x, z, size } of pebbles)
		expect(Math.hypot(x, z) + size + MARGIN, `a pebble at ${x}, ${z}`).toBeLessThan(
			rimRadius(bearingOf(x, z)),
		);
});

test('the foam breaks white on both arms, a little thinner on the east', () => {
	expect(foamArmFactor(POOL.x + 1)).toBeCloseTo(FOAM_ARM.east, 6);
	expect(foamArmFactor(POOL.x - 1)).toBeCloseTo(FOAM_ARM.west, 6);
	expect(FOAM_ARM.east).toBeGreaterThan(0.8);
	expect(FOAM_ARM.east).toBeLessThan(FOAM_ARM.west);
	expect(FOAM_ARM.west).toBeGreaterThan(0.9);
	expect(FOAM_ARM.west).toBeLessThanOrEqual(1.25);
});

test('a few stones of different height sit in the bed of each lip and part the water', () => {
	for (const lip of [LIPS.west, LIPS.east]) {
		const stones = lipStones(lip);
		expect(stones.length).toBeGreaterThanOrEqual(3);
		expect(stones.length).toBeLessThanOrEqual(5);
		expect(new Set(stones.map(({ top }) => top)).size).toBe(stones.length);
		const slope = streamSlope(lip);
		for (const { x, z, size, top, foot } of stones) {
			// It stands wholly on the bed, close up the creek from the edge, so no part of it hangs free.
			const out = (Math.sign(lip) * (x - lip + slope * (z - streamZ(lip)))) / Math.hypot(1, slope);
			expect(out).toBeLessThan(-size);
			expect(out).toBeGreaterThan(-1.5 * size);
			// At the least a third of its height is sunk in the bed all round its middle.
			const height = WATER + top - foot;
			for (const [dx, dz] of [
				[0, 0],
				[0.4, 0],
				[-0.4, 0],
				[0, 0.4],
				[0, -0.4],
			] as const)
				expect(groundHeight(x + dx * size, z + dz * size) - foot).toBeGreaterThan(height / 3);
		}
		const covered = stones.reduce((sum, { size }) => sum + 2 * size, 0);
		expect(covered).toBeLessThan(1.2 * streamHalf(lip));
	}
});
