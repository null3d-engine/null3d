import { describe, expect, it } from 'bun:test';
import { presetSettings, QUALITY_PRESETS } from '../quality/presets';
import type { EngineOptions } from './engine';
import { pageSettingsOf } from './page-settings';
import { parseSwitches } from './switches';

/** The options that every page gives; the settings read neither. */
const PAGE = { canvas: {}, sketch: 'sketch.js' } as unknown as EngineOptions;

describe('pageSettingsOf', () => {
	const mode = (options: Partial<EngineOptions>, address: string) =>
		QUALITY_PRESETS.map(
			(preset) =>
				presetSettings(preset, pageSettingsOf({ ...PAGE, ...options }, parseSwitches(address)))
					.antialias,
		);

	it("draws each preset's own anti-aliasing mode where the page names none", () => {
		expect(mode({}, '')).toEqual(['fxaa', 'fxaa', 'fxaa', 'msaa']);
	});

	it('draws the mode of the antialias option on every preset', () => {
		expect(mode({ antialias: 'msaa' }, '')).toEqual(['msaa', 'msaa', 'msaa', 'msaa']);
		expect(mode({ antialias: 'fxaa' }, '')).toEqual(['fxaa', 'fxaa', 'fxaa', 'fxaa']);
	});

	it('draws the mode of ?aa= on every preset, whatever the option says', () => {
		expect(mode({}, '?aa=msaa')).toEqual(['msaa', 'msaa', 'msaa', 'msaa']);
		expect(mode({ antialias: 'msaa' }, '?aa=none')).toEqual(['none', 'none', 'none', 'none']);
	});

	it('draws one sample for each pixel under ?upscale=, whatever else names a mode', () => {
		expect(mode({ antialias: 'msaa' }, '?upscale=1.5&aa=msaa')).toEqual(
			QUALITY_PRESETS.map(() => 'none'),
		);
		expect(mode({ antialias: 'msaa' }, '?upscale=1.5&upscale-by=fxaa')).toEqual(
			QUALITY_PRESETS.map(() => 'fxaa'),
		);
	});
});
