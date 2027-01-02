import { describe, expect, it } from 'bun:test';
import type { Quality, QualityPreset } from '@null3d/engine';
import {
	HIGH_AO_SCALE,
	HIGH_CLOUD_STEPS,
	highShowcaseSettings,
	keepHighShowcaseSettings,
} from './showcase-high';

describe('High showcase values', () => {
	it('gives High cheaper cloud steps and screen grid, and no other preset a value', () => {
		expect(highShowcaseSettings('high')).toEqual({
			cloudSteps: HIGH_CLOUD_STEPS,
			aoScale: HIGH_AO_SCALE,
		});
		expect(highShowcaseSettings('high')?.cloudSteps).toBe(24);
		expect(highShowcaseSettings('high')?.aoScale).toBe(0.25);
		for (const preset of ['low', 'medium', 'ultra'] as const)
			expect(highShowcaseSettings(preset)).toBeUndefined();
	});

	it('sets High values when a page changes to High, and leaves other changes alone', () => {
		let preset: QualityPreset = 'medium';
		const sets: unknown[] = [];
		const quality = {
			get preset() {
				return preset;
			},
			set: (values: unknown) => {
				sets.push(values);
				return Promise.resolve();
			},
		} as unknown as Quality;
		const keep = keepHighShowcaseSettings(quality);
		keep();
		expect(sets).toEqual([]);
		// A change of this scene's own settings while the preset stays does not override it.
		preset = 'high';
		keep();
		expect(sets).toEqual([{ cloudSteps: 24, aoScale: 0.25 }]);
		keep();
		expect(sets).toEqual([{ cloudSteps: 24, aoScale: 0.25 }]);
		preset = 'ultra';
		keep();
		expect(sets).toEqual([{ cloudSteps: 24, aoScale: 0.25 }]);
		preset = 'high';
		keep();
		expect(sets).toEqual([
			{ cloudSteps: 24, aoScale: 0.25 },
			{ cloudSteps: 24, aoScale: 0.25 },
		]);
	});
});
