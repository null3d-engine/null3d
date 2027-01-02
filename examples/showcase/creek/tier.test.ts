// The Creek lightens in the lowest quality tier without touching the four presets: the sun's
// shadow edges harden, the fallen litter decals draw nothing, the far air loses its haze, the
// baked probe grid leaves, and the water add-on draws its lighter surface. The shared stage's
// fog and lit shafts, the saved wishes and the water surface swap have their own tests. These
// checks read the same cuts that the sketch applies.
import { describe, expect, it } from 'bun:test';
import {
	creekPrepass,
	creekTierCuts,
	SUN_DISC,
	TIER_DETAIL,
	TIER_MIRROR_LAYERS,
	TIER_PLANTING,
	tierPlants,
} from './parts';

describe('the lowest quality tier of the Creek', () => {
	it('draws hard sun shadow edges, no far haze, no litter decals and no probe grid', () => {
		expect(creekTierCuts(true)).toEqual({
			angularSize: 0,
			litter: false,
			bounce: false,
			aerialPerspective: 0,
		});
	});

	it('keeps the four presets’ own look above the tier', () => {
		expect(creekTierCuts(false)).toEqual({
			angularSize: SUN_DISC.clear,
			litter: true,
			bounce: true,
			aerialPerspective: 1,
		});
		// A hazy hour softens the sun's edge; the tier keeps it hard.
		const hazy = SUN_DISC.hazy;
		expect(creekTierCuts(false, 0).angularSize).toBeCloseTo(hazy, 10);
		expect(creekTierCuts(true, 0).angularSize).toBe(0);
	});

	it('draws its ground, walls, water and rocks coarser, and stands half its ground cover', () => {
		// Low builds at 160, 160 and 2: the tier's values are deeper and at most the preset's own.
		expect(TIER_DETAIL.land).toBeLessThan(160);
		expect(TIER_DETAIL.water).toBeLessThan(160);
		expect(TIER_DETAIL.rock).toBeLessThan(2);
		expect(Math.min(320, TIER_DETAIL.land)).toBe(TIER_DETAIL.land);
		const spots = ['a', 'b', 'c', 'd', 'e'];
		expect(tierPlants(spots, true)).toEqual(['a', 'c', 'e']);
		expect(tierPlants(spots, false)).toBe(spots);
		// The trees of each kind take the same thinning.
		const trees = [
			{ kind: 'maple', at: 0 },
			{ kind: 'maple', at: 1 },
			{ kind: 'pine', at: 2 },
		];
		expect(
			tierPlants(
				trees.filter((tree) => tree.kind === 'maple'),
				true,
			),
		).toEqual([{ kind: 'maple', at: 0 }]);
		expect(TIER_PLANTING).toBeLessThan(1);
	});

	it('draws the sky alone into its mirror at a tier start', () => {
		// A mask of zero draws no object; the sky's features still draw in the reflection view.
		expect(TIER_MIRROR_LAYERS).toBe(0);
	});

	it('leaves the tier’s prepass to the engine unless the address fixes it', () => {
		expect(creekPrepass(null, true, 'webgpu')).toBeNull();
		expect(creekPrepass(null, true, 'webgl2')).toBeNull();
		expect(creekPrepass('on', true, 'webgpu')).toBe(true);
		expect(creekPrepass('off', true, 'webgpu')).toBe(false);
		expect(creekPrepass('on', false, 'webgpu')).toBe(true);
		expect(creekPrepass('off', false, 'webgl2')).toBe(false);
		expect(creekPrepass(null, false, 'webgl2')).toBe(true);
		expect(creekPrepass(null, false, 'webgpu')).toBe(false);
		expect(creekPrepass(null, false, 'webgpu-compat')).toBe(false);
	});
});
