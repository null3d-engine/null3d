// The Island lightens in the lowest quality tier without touching the four presets: no haze on far
// things, hard sun shadows, the analytic sky, far shadow cascades every eighth frame, far sun
// shadows off, no probe grid, and Low's own anisotropic filtering. The shared stage controls, the
// saved wishes, the cloud shade and the probe grid have their own tests; the sea add-on pauses its
// state grid in the tier on its own.
import { describe, expect, it } from 'bun:test';
import {
	ISLAND_OWN,
	islandOwnValues,
	islandTierCuts,
	islandTierValues,
	SUN_ANGULAR_SIZE,
} from './parts';

describe('the lowest quality tier of the Island', () => {
	it('clears the air, hardens the sun, lightens the sky and drops the optional work', () => {
		expect(islandTierCuts(true)).toEqual({
			angularSize: 0,
			aerialPerspective: 0,
			physicalSky: false,
			farCascadeInterval: 8,
			maxAnisotropy: 2,
			terrainWetness: false,
			farShadows: false,
			landShadowSteps: 0,
			bounce: false,
		});
	});

	it('keeps the four presets’ own look above the tier', () => {
		expect(islandTierCuts(false)).toEqual({
			angularSize: SUN_ANGULAR_SIZE,
			aerialPerspective: 1.5,
			physicalSky: true,
			farCascadeInterval: 2,
			maxAnisotropy: 16,
			terrainWetness: true,
			farShadows: true,
			landShadowSteps: null,
			bounce: true,
		});
	});

	it('writes the tier’s live values and gives back the sketch’s own and the current preset’s steps', () => {
		expect(islandTierValues(islandTierCuts(true))).toEqual({
			physicalSky: false,
			farCascadeInterval: 8,
			maxAnisotropy: 2,
			landShadowSteps: 0,
		});
		expect(islandOwnValues(24)).toEqual({
			...ISLAND_OWN,
			physicalSky: true,
			farCascadeInterval: 2,
			maxAnisotropy: 16,
			landShadowSteps: 24,
		});
		expect(ISLAND_OWN).toEqual({ physicalSky: true, farCascadeInterval: 2, maxAnisotropy: 16 });
	});
});
