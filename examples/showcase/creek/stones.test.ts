// Every stone of the creek stands wholly on the cliff's top: no rock and no pebble may hang past the
// rim, where it would float in the air beside the walls.
import { expect, test } from 'bun:test';
import { random } from '../../lib/procedural';
import { groundStones } from './cover';
import {
	bearingOf,
	GRAVEL,
	gravelPlace,
	groundHeight,
	islandDistance,
	LIPS,
	POOL,
	rimRadius,
	streamHalf,
	streamSlope,
	streamZ,
	WATER,
} from './land';
import {
	FOAM_ARM,
	FOAM_BOX,
	foamArmFactor,
	lipStones,
	pebblePlaces,
	ROCK_REACH,
	rockPlaces,
	rocksInCurrent,
	stateFoamSources,
	wakes,
} from './stones';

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

test('the stones of both banks touch one another, and the large ones stand astride the water', () => {
	const stones = rockPlaces().filter(({ kind, wake }) => kind === 'bank' && wake > 0);
	const large = stones.filter(({ size }) => size > 0.45);
	expect(large.length).toBeGreaterThan(20);
	const alone = stones.filter(
		(stone) =>
			!stones.some(
				(other) =>
					other !== stone &&
					Math.hypot(other.x - stone.x, other.z - stone.z) < 0.8 * (other.size + stone.size),
			),
	);
	expect(alone.length / stones.length, 'the stones that touch no other').toBeLessThan(0.1);
	const astride = large.filter(({ x, z, size }) => {
		const heights = [-size, 0, size].map((out) => groundHeight(x, z + out));
		return Math.min(...heights) < WATER && Math.max(...heights) > WATER;
	});
	expect(astride.length / large.length, 'the large stones at the water’s edge').toBeGreaterThan(
		0.7,
	);
});

test('the raked gravel lies level from end to end', () => {
	let steepest = 0;
	for (let x = GRAVEL.from - 3; x < GRAVEL.to + 3; x += 0.25)
		for (let z = 0; z < 11; z += 0.25)
			if (gravelPlace(x, z).edge < -0.2 && islandDistance(x, z) > 0.35)
				steepest = Math.max(steepest, Math.abs(groundHeight(x, z) - GRAVEL.height));
	expect(steepest, 'meters off the level').toBeLessThan(0.06);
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

test('where the tour looks along the water from low down, no rock and no foam of one lies under it', () => {
	const rocks = rocksInCurrent(rockPlaces(), random(43));
	for (const [from, to] of [
		[-13, -1],
		[8.5, 17.5],
	] as const) {
		const here = rocks.filter(({ x }) => x > from && x < to);
		const standing = here.filter(({ sunken }) => !sunken);
		expect(standing.length).toBeGreaterThan(3);
		for (const { over } of standing) expect(over).toBeGreaterThan(0.04);
		const left = here.filter(({ sunken }) => sunken);
		expect(left.length).toBeGreaterThan(3);
		expect(wakes(left, random(43))).toHaveLength(0);
		expect(wakes(standing, random(43)).length).toBeGreaterThan(0);
	}
});

test('a wake runs in strands with clear water between them, so it holds no wide patch of solid foam', () => {
	const next = random(43);
	const marks = wakes(rocksInCurrent(rockPlaces(), next), next);
	const PATCH = 0.2;
	/** True where a mark's own foam, without the reach past it, covers a point. */
	const white = (x: number, z: number) =>
		marks.some((mark) => (mark.x - x) ** 2 + (mark.z - z) ** 2 < mark.r ** 2);
	const around = Array.from({ length: 8 }, (_, k) => [
		PATCH * Math.cos((k * Math.PI) / 4),
		PATCH * Math.sin((k * Math.PI) / 4),
	]);
	let patches = 0;
	for (const { x, z } of marks)
		if (around.every(([dx, dz]) => white(x + (dx as number), z + (dz as number)))) patches++;
	expect(marks.length).toBeGreaterThan(0);
	expect(patches / marks.length, 'the marks inside a solid patch').toBeLessThan(0.01);
});

test('no loose stone sticks out of a steep bank or shows air under its edge', () => {
	for (const { x, z, size, rest } of [...pebblePlaces(6000), ...groundStones()]) {
		const [qx, qy, qz, qw] = rest as [number, number, number, number];
		/** A point of the stone's middle plane, at its place in the garden. */
		const turned = (a: number, b: number) => [
			x + (1 - 2 * (qy * qy + qz * qz)) * a + 2 * (qx * qz + qy * qw) * b,
			groundHeight(x, z) + 2 * (qx * qy + qz * qw) * a + 2 * (qy * qz - qx * qw) * b,
			z + 2 * (qx * qz - qy * qw) * a + (1 - 2 * (qx * qx + qy * qy)) * b,
		];
		for (let k = 0; k < 8; k++) {
			const angle = (k / 8) * Math.PI * 2;
			const [px, py, pz] = turned(Math.cos(angle) * size * 0.7, Math.sin(angle) * size * 0.7);
			expect(
				(py as number) - groundHeight(px as number, pz as number),
				`the air under the stone at ${x.toFixed(2)}, ${z.toFixed(2)}, in meters`,
			).toBeLessThan(0.01 + 0.25 * size);
		}
	}
});

test('the stones in the current feed the state grid with pushes inside its box', () => {
	const rocks = rocksInCurrent(rockPlaces(), random(43));
	const sources = stateFoamSources(rocks, FOAM_BOX);
	expect(sources.length).toBeGreaterThan(0);
	expect(sources.length).toBeLessThanOrEqual(256);
	const [ox, oz] = FOAM_BOX.origin;
	const [sx, sz] = FOAM_BOX.size;
	for (const source of sources) {
		expect(source.x).toBeGreaterThan(ox);
		expect(source.x).toBeLessThan(ox + sx);
		expect(source.z).toBeGreaterThan(oz);
		expect(source.z).toBeLessThan(oz + sz);
		expect(source.radius).toBeGreaterThan(0.5);
		expect(source.foam).toBeGreaterThan(0.5);
	}
});
