// The leaves that the maples drop: only a maple that has leaves sheds some, in its own color, and
// they gather against the stones and the trunks, on ground that ends at the cliff's edge.
import { expect, test } from 'bun:test';
import { MAPLE_TINTS } from './cover';
import { groundHeight, RIM } from './land';
import { laidLeaves, leafCrowns, leafGround, leafStones } from './leaves';
import { onSteps } from './steps';
import { rockPlaces } from './stones';
import { placeValley } from './valley';

const { trees } = placeValley();

test('every maple with leaves drops some in its own color, from inside its crown', () => {
	const maples = trees.filter(({ kind, color }) => kind === 'maple' && color !== 'bare');
	const crowns = leafCrowns(trees);
	expect(crowns.length).toBe(maples.length);
	crowns.forEach(({ at, radius, colors }, k) => {
		const maple = maples[k] as (typeof maples)[number];
		expect([at[0], at[2]]).toEqual([maple.x, maple.z]);
		expect(at[1]).toBeGreaterThan(maple.y);
		expect(radius).toBeGreaterThan(0);
		expect(colors?.[0]).toEqual(MAPLE_TINTS[maple.color as keyof typeof MAPLE_TINTS]);
		expect(colors?.length, 'the colors that one maple sheds').toBeGreaterThan(2);
	});
});

test('the leaves gather against every rock and trunk, whose tops stand over the ground', () => {
	const stones = leafStones(trees);
	expect(stones.length).toBeGreaterThan(rockPlaces().length + trees.length);
	for (const { at, radius } of stones) {
		expect(radius).toBeGreaterThan(0);
		expect(at.every(Number.isFinite)).toBe(true);
	}
	for (const { x, z } of rockPlaces())
		expect(stones.some(({ at }) => at[0] === x && at[2] === z && at[1] > groundHeight(x, z))).toBe(
			true,
		);
});

test('the ground that holds leaves ends at the edge of the cliff', () => {
	expect(leafGround(0, 0)).toBe(groundHeight(0, 0));
	for (let turn = 0; turn < 6; turn++)
		expect(leafGround(Math.cos(turn) * RIM * 1.6, Math.sin(turn) * RIM * 1.6)).toBeNaN();
});

test('leaves lie on the stone steps, over the ground, in the colors of a maple near them', () => {
	const laid = laidLeaves(trees);
	const shed = new Set(leafCrowns(trees).flatMap(({ colors }) => colors ?? []));
	expect(laid.length).toBeGreaterThan(50);
	for (const { at, color } of laid) {
		expect(onSteps(at[0], at[2]), `${at} on the steps`).toBe(true);
		expect(at[1]).toBeGreaterThan(groundHeight(at[0], at[2]));
		expect(shed.has(color as never)).toBe(true);
	}
});
