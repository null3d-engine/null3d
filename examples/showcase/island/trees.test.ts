// The island's trees hand over from their near meshes to their cards in groups, so one frame takes
// one group's cards rather than every tree of a species at once. This holds the split that the
// plant's batches take their stands from: each group owns its own stands, every stand stands in
// exactly one group, and the groups' switches are the impostors' own spread distances, in order.
import { describe, expect, it } from 'bun:test';
import { HAND_OVER_GROUPS, handOverSwitches } from '@null3d/impostors';
import { SQUARE } from './plan';
import {
	CARD_HAND_OVER_PIXELS,
	cardHandOver,
	handOverGroups,
	LEAF_CASTER_REACH,
	TREE_SHARE,
	treesAtShare,
} from './trees';

/** A stand-in for a tree's stand: only its place in the plan matters to the split. */
const stands = (count: number): number[] => Array.from({ length: count }, (_, k) => k);

describe('a plant hands its trees over in groups', () => {
	it('splits the stands by their order, one list per group', () => {
		const groups = handOverGroups(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 200);
		expect(groups.map((group) => group.stands)).toEqual([
			['a', 'e'],
			['b', 'f'],
			['c', 'g'],
			['d'],
		]);
	});

	it('stands every tree exactly once', () => {
		for (const count of [1, 2, 3, 7, 100, 1001]) {
			const split = handOverGroups(stands(count), 200);
			const all = split.flatMap((group) => group.stands);
			expect(all.length).toBe(count);
			expect(new Set(all).size).toBe(count);
			// Every stand keeps the plan's order within its own group.
			for (const group of split)
				for (let k = 1; k < group.stands.length; k++)
					expect(group.stands[k] as number).toBeGreaterThan(group.stands[k - 1] as number);
		}
	});

	it("gives each group its own switch, in the impostors' spread order", () => {
		const switches = handOverSwitches(200);
		expect(switches).toHaveLength(HAND_OVER_GROUPS);
		const groups = handOverGroups(stands(40), 200);
		expect(groups.map((group) => group.switchDistance)).toEqual(switches);
		for (let k = 1; k < groups.length; k++)
			expect((groups[k] as (typeof groups)[number]).switchDistance).toBeGreaterThan(
				(groups[k - 1] as (typeof groups)[number]).switchDistance,
			);
	});

	it('gives the first group the earliest switch and the last the latest', () => {
		const groups = handOverGroups(stands(40), 200);
		expect(groups[0]?.switchDistance).toBeLessThan(200);
		expect(groups.at(-1)?.switchDistance).toBeGreaterThan(200);
		// The cards stand behind every group, from the earliest switch they write.
		expect(groups[0]?.switchDistance).toBeCloseTo(200 * (1 - 0.06), 9);
	});

	it('leaves out the groups that a plant has too few stands to fill', () => {
		const groups = handOverGroups(stands(2), 200);
		expect(groups).toHaveLength(2);
		expect(groups.map((group) => group.stands)).toEqual([[0], [1]]);
	});

	it('leaves a plant with no stands in no group at all', () => {
		expect(handOverGroups([], 200)).toEqual([]);
	});
});

describe('a plant hands over at a height in the pixels that thin its leaves', () => {
	/** The distance of the hand-over on a canvas of 860 CSS pixels in height, seen at 50 degrees. */
	const distance = (pixelRatio: number, renderScale: number, cardPixelRatio: number): number =>
		cardHandOver(
			{
				engine: { viewport: { height: 860, pixelRatio } },
				quality: { renderScale, settings: { cardPixelRatio } },
			},
			{ fov: 50 },
			{ size: [6, 10] },
			[{ size: 0.5 }, { size: 1 }, { size: 3 }],
			CARD_HAND_OVER_PIXELS,
		);
	/** The pixels that the plant of middle size covers from `at` meters, in a picture of `rows` rows. */
	const tall = (at: number, rows: number): number =>
		(10 * rows) / (2 * Math.tan((25 * Math.PI) / 180) * at);

	it('at one distance on a plain and on a dense screen', () => {
		expect(tall(distance(1, 1, 2), 860)).toBeCloseTo(CARD_HAND_OVER_PIXELS, 6);
		expect(distance(2, 1, 2)).toBeCloseTo(distance(1, 1, 2), 6);
		expect(distance(2, 0.6, 2)).toBeCloseTo(distance(1, 1, 2), 6);
	});

	it('in drawn pixels where the preset counts one pixel to a CSS pixel', () => {
		expect(tall(distance(2, 1, 1), 2 * 860)).toBeCloseTo(CARD_HAND_OVER_PIXELS, 6);
	});

	it('nearer once the picture has fewer pixels than CSS pixels', () => {
		expect(distance(1, 0.5, 2)).toBeCloseTo(distance(1, 1, 2) / 2, 6);
	});
});

describe("the square's stone beds", () => {
	it('hold their trees at every share of the plan', () => {
		const planted = (share: number) =>
			treesAtShare(share).filter(
				({ x, z }) => Math.abs(x - SQUARE.x) < SQUARE.hx && Math.abs(z - SQUARE.z) < SQUARE.hz,
			).length;
		expect(planted(0)).toBe(4);
		expect(planted(1)).toBe(4);
	});

	it('stand no tree twice', () => {
		const trees = treesAtShare(1);
		expect(new Set(trees).size).toBe(trees.length);
	});
});

describe('the High tree values', () => {
	it('stands 72 per cent of the plan trees at High and keeps the other presets as they were', () => {
		expect(TREE_SHARE).toEqual({ low: 0.3, medium: 0.55, high: 0.72, ultra: 1 });
	});

	it('reaches leaf shadows to 36 m at High and 60 m on every other preset', () => {
		expect(LEAF_CASTER_REACH).toEqual({ low: 60, medium: 60, high: 36, ultra: 60 });
	});
});
