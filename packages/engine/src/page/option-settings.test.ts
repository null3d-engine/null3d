import { describe, expect, test } from 'bun:test';
import {
	checkedSettings,
	LIMIT_SETTINGS,
	presetSettings,
	QUALITY_PRESETS,
} from '../quality/presets';
import { optionSettings } from './option-settings';
import { parseSwitches } from './switches';

describe('optionSettings', () => {
	test('reads each limit that the page gives', () => {
		const limits = {
			textureMemoryMiB: 100,
			geometryMemoryMiB: 40,
			shadowMemoryMiB: 5,
			maxPixels: 500_000,
		};
		expect(Object.keys(limits)).toEqual([...LIMIT_SETTINGS]);
		expect(optionSettings(limits, {})).toMatchObject(limits);
	});

	test('takes a switch of the page address over the option', () => {
		const options = { antialias: 'fxaa', depthPrepass: true } as const;
		expect(optionSettings(options, { antialias: 'none' })).toMatchObject({
			antialias: 'none',
			depthPrepass: true,
		});
	});

	test('starts a page at the limits of its preset, whatever it asks for', () => {
		const huge = {
			textureMemoryMiB: 4096,
			geometryMemoryMiB: 9999,
			shadowMemoryMiB: 999,
			maxPixels: Number.POSITIVE_INFINITY,
		};
		for (const preset of ['low', 'medium', 'high'] as const) {
			const settings = checkedSettings(preset, preset, optionSettings(huge, {}));
			for (const name of LIMIT_SETTINGS) expect(settings[name]).toBe(presetSettings(preset)[name]);
		}
		const phone = { textureCapMiB: 1008 };
		const ultra = checkedSettings('high', 'ultra', optionSettings(huge, {}), 'webgpu', phone);
		expect(ultra).toMatchObject({ ...huge, textureMemoryMiB: 1008 });
	});
});

describe('the anti-aliasing mode of a start', () => {
	const mode = (options: Parameters<typeof optionSettings>[0], address: string) =>
		QUALITY_PRESETS.map(
			(preset) => presetSettings(preset, optionSettings(options, parseSwitches(address))).antialias,
		);

	test("draws each preset's own anti-aliasing mode where the page names none", () => {
		expect(mode({}, '')).toEqual(['fxaa', 'fxaa', 'fxaa', 'msaa']);
	});

	test('draws the mode of the antialias option on every preset', () => {
		expect(mode({ antialias: 'msaa' }, '')).toEqual(['msaa', 'msaa', 'msaa', 'msaa']);
		expect(mode({ antialias: 'fxaa' }, '')).toEqual(['fxaa', 'fxaa', 'fxaa', 'fxaa']);
	});

	test('draws the mode of ?aa= on every preset, whatever the option says', () => {
		expect(mode({}, '?aa=msaa')).toEqual(['msaa', 'msaa', 'msaa', 'msaa']);
		expect(mode({ antialias: 'msaa' }, '?aa=none')).toEqual(['none', 'none', 'none', 'none']);
	});

	test('draws one sample for each pixel under ?upscale=, whatever else names a mode', () => {
		expect(mode({ antialias: 'msaa' }, '?upscale=1.5&aa=msaa')).toEqual(
			QUALITY_PRESETS.map(() => 'none'),
		);
		expect(mode({ antialias: 'msaa' }, '?upscale=1.5&upscale-by=fxaa')).toEqual(
			QUALITY_PRESETS.map(() => 'fxaa'),
		);
	});
});
