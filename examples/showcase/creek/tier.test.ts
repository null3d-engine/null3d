// The Creek lightens in the lowest quality tier without touching the four presets: the sun's
// shadow edges harden, the air clears and its lit shafts leave, the fallen litter decals draw
// nothing, the baked probe grid leaves, and the water add-on draws its lighter surface. These
// checks read the same cuts that the sketch applies.
import { describe, expect, it } from 'bun:test';
import { creekTierCuts, SUN_DISC } from './parts';

describe('the lowest quality tier of the Creek', () => {
	it('draws hard sun shadow edges, clear air, no lit shafts and no litter decals', () => {
		expect(creekTierCuts(true)).toEqual({
			angularSize: 0,
			fog: false,
			shafts: false,
			litter: false,
			bounce: false,
		});
	});

	it('keeps the four presets’ own look above the tier', () => {
		expect(creekTierCuts(false)).toEqual({
			angularSize: SUN_DISC.clear,
			fog: true,
			shafts: true,
			litter: true,
			bounce: true,
		});
		// A hazy hour softens the sun's edge; the tier keeps it hard.
		const hazy = SUN_DISC.hazy;
		expect(creekTierCuts(false, 0).angularSize).toBeCloseTo(hazy, 10);
		expect(creekTierCuts(true, 0).angularSize).toBe(0);
	});
});
