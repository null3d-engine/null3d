// The Island lightens in the lowest quality tier without touching the four presets: clear air with
// no lit shafts and no haze on far things, hard sun shadows, the analytic sky, cloud shade off, far
// shadow cascades every eighth frame, the terrain's wet band off, no hills' far shadows and no
// harbour state grid, no probe grid, and Low's own anisotropic filtering.
import { describe, expect, it } from 'bun:test';
import { islandTierCuts, SUN_ANGULAR_SIZE } from './parts';

describe('the lowest quality tier of the Island', () => {
	it('clears the air, hardens the sun, lightens the sky and drops the optional work', () => {
		expect(islandTierCuts(true)).toEqual({
			angularSize: 0,
			fog: false,
			shafts: false,
			aerialPerspective: 0,
			physicalSky: false,
			farCascadeInterval: 8,
			maxAnisotropy: 2,
			cloudShade: false,
			terrainWetness: false,
			farShadows: false,
			harbourState: false,
			bounce: false,
		});
	});

	it('keeps the four presets’ own look above the tier', () => {
		expect(islandTierCuts(false)).toEqual({
			angularSize: SUN_ANGULAR_SIZE,
			fog: true,
			shafts: true,
			aerialPerspective: 1.5,
			physicalSky: true,
			farCascadeInterval: 2,
			maxAnisotropy: 16,
			cloudShade: true,
			terrainWetness: true,
			farShadows: true,
			harbourState: true,
			bounce: true,
		});
	});
});
