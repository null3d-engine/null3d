// The Island lightens in the lowest quality tier without touching the four presets: no haze on far
// things, hard sun shadows, the analytic sky, far shadow cascades every eighth frame, far sun
// shadows off, no probe grid, and Low's own anisotropic filtering. The shared stage controls, the
// saved wishes, the cloud shade and the probe grid have their own tests; the sea add-on pauses its
// state grid in the tier on its own.
import { describe, expect, it } from 'bun:test';
import {
	ISLAND_OWN,
	islandOwnValues,
	islandSteps,
	islandTierCuts,
	islandTierValues,
	SUN_ANGULAR_SIZE,
	TIER_CLIFF_STRAY,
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
			lodShadowThreshold: 2,
			landShadowSteps: 24,
		});
		expect(ISLAND_OWN).toEqual({
			physicalSky: true,
			farCascadeInterval: 2,
			maxAnisotropy: 16,
			lodShadowThreshold: 2,
		});
	});

	it('draws the cliff rock coarse from nearer at a tier start', () => {
		expect(TIER_CLIFF_STRAY).toBeGreaterThan(1);
	});

	it('gives back the current preset’s far sun shadow steps in every order', () => {
		const tiered = islandTierValues(islandTierCuts(true));
		// A tier start at Low: the tier writes none, and the exit gives Low's own steps back.
		const started = islandSteps(0);
		expect(tiered.landShadowSteps).toBe(0);
		expect(islandOwnValues(started.preset).landShadowSteps).toBe(0);
		// Picked above the tier: the new preset writes its steps, the tier takes them, the exit gives them back.
		const pickedAbove = islandSteps(0);
		pickedAbove.picked({ landShadowSteps: 24 });
		expect(tiered.landShadowSteps).toBe(0);
		expect(islandOwnValues(pickedAbove.preset).landShadowSteps).toBe(24);
		// Picked while the tier draws: its steps are noted before the tier writes none again.
		const pickedInTier = islandSteps(0);
		pickedInTier.picked({ landShadowSteps: 24 });
		expect(islandOwnValues(pickedInTier.preset).landShadowSteps).toBe(24);
		expect(tiered.landShadowSteps).toBe(0);
	});
});
