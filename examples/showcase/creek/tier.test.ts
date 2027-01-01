// The Creek lightens in the lowest quality tier without touching the four presets: the sun's
// shadow edges harden, the fallen litter decals draw nothing, the far air loses its haze, the
// baked probe grid leaves, the depth prepass leaves, and the water add-on draws its lighter
// surface. The shared stage's
// fog and lit shafts, the saved wishes and the water surface swap have their own tests. These
// checks read the same cuts that the sketch applies.
import { describe, expect, it } from 'bun:test';
import { creekTierCuts, SUN_DISC } from './parts';

describe('the lowest quality tier of the Creek', () => {
	it('draws hard sun shadow edges, no far haze, no litter decals and no probe grid', () => {
		expect(creekTierCuts(true)).toEqual({
			angularSize: 0,
			litter: false,
			bounce: false,
			aerialPerspective: 0,
			prepass: false,
		});
	});

	it('keeps the four presets’ own look above the tier', () => {
		expect(creekTierCuts(false)).toEqual({
			angularSize: SUN_DISC.clear,
			litter: true,
			bounce: true,
			aerialPerspective: 1,
			prepass: null,
		});
		// A hazy hour softens the sun's edge; the tier keeps it hard.
		const hazy = SUN_DISC.hazy;
		expect(creekTierCuts(false, 0).angularSize).toBeCloseTo(hazy, 10);
		expect(creekTierCuts(true, 0).angularSize).toBe(0);
	});
});
