import { describe, expect, test } from 'bun:test';
import { checkedSettings, LIMIT_SETTINGS, presetSettings } from '../quality/presets';
import { optionSettings } from './option-settings';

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
