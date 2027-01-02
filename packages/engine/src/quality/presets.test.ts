import { beforeEach, describe, expect, it } from 'bun:test';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { DEFAULT_MAXIMUM_MIB, MAX_MAXIMUM_MIB, MIN_MAXIMUM_MIB } from '../page/loader';
import type { Tier } from '../shared/tier';
import { PLANNED_SETTINGS, SETTING_DOCS, settingRows } from './preset-docs';
import {
	capPixels,
	checkedSettings,
	checkSettings,
	describeValues,
	drawsBounceLight,
	drawsHdrLight,
	fitTextureSize,
	holdLimits,
	LIMIT_SETTINGS,
	LIVE_SETTINGS,
	LOWEST_TIER_REFLECTION,
	LOWEST_TIER_SCALE,
	limitBytes,
	limitKiB,
	lowered,
	lowestTierCuts,
	lowestTierSettings,
	MIB,
	presetArgument,
	presetLimit,
	presetOption,
	presetSettings,
	presetValue,
	QUALITY_PRESETS,
	QUALITY_SETTINGS,
	type QualityPreset,
	type QualitySettingName,
	type QualitySettings,
	type Setting,
	type SettingValues,
	SKETCH_SETTINGS,
	SMALL_TABLET_MIN_PIXEL_RATIO,
	takesValue,
	targetFpsOption,
	tierRestoreSettings,
} from './presets';

// The page sets the table of fixes that ends each error's message before it can raise an error.
beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Every row of the preset table, applied and planned. */
const ROWS = settingRows();

/** A value's place in its setting's order of cost: a higher number costs more. */
function cost(values: SettingValues, value: unknown): number {
	if (values === 'flag') return value ? 1 : 0;
	if ('min' in values) return values.heavierBelow ? -(value as number) : (value as number);
	return (values as readonly unknown[]).indexOf(value);
}

/** The settings that a sketch reads and changes: those that can change after the load. */
type SketchSettingName = {
	[K in QualitySettingName]: (typeof QUALITY_SETTINGS)[K]['changes'] extends 'load' ? never : K;
}[QualitySettingName];

/** True when the public settings type has a member for each such setting, and no other. */
const sameNames: [SketchSettingName] extends [keyof QualitySettings]
	? [keyof QualitySettings] extends [SketchSettingName]
		? true
		: false
	: false = true;

/** Each row of preset values of a setting: every GPU path's, and WebGL2's own where it has one. */
function valueRows(setting: Setting): (readonly unknown[])[] {
	return setting.webgl2 ? [setting.presets, setting.webgl2] : [setting.presets];
}

describe('the preset table', () => {
	it('gives every setting a value on each preset, which the setting takes', () => {
		for (const { name, setting } of ROWS)
			for (const presets of valueRows(setting)) {
				expect([name, presets.length]).toEqual([name, QUALITY_PRESETS.length]);
				for (const value of presets)
					expect([name, value, takesValue(setting.values, value)]).toEqual([name, value, true]);
			}
	});

	it('makes each preset as light as the next one up, or lighter, in every setting', () => {
		// The ratio that leaf cards count up to costs nothing by itself: the test below checks what it
		// makes with the settings that it multiplies.
		for (const { name, setting } of ROWS.filter((row) => row.name !== 'cardPixelRatio'))
			for (const presets of valueRows(setting))
				for (let k = 1; k < presets.length; k++) {
					const { values } = setting;
					const lighterOrSame = cost(values, presets[k - 1]) <= cost(values, presets[k]);
					expect([name, QUALITY_PRESETS[k - 1], lighterOrSame]).toEqual([
						name,
						QUALITY_PRESETS[k - 1],
						true,
					]);
				}
	});

	it('thins leaf cards on each preset at the size of the next one up, or at a larger one', () => {
		const sizes = (screen: number) =>
			QUALITY_PRESETS.map((preset) => {
				const value = (
					name: 'maxPixelRatio' | 'cardThinning' | 'cardPixelRatio' | 'lodThreshold',
				) => presetValue(name, preset);
				const ratio = Math.min(screen, value('maxPixelRatio'));
				const density = Math.min(ratio, value('cardPixelRatio'));
				// The card's size in CSS pixels, which is what the eye sees.
				return (value('cardThinning') * value('lodThreshold') * density) / ratio;
			});
		for (const screen of [1, 1.25, 1.5, 2, 2.625, 3]) {
			const [low, medium, high, ultra] = sizes(screen) as [number, number, number, number];
			expect([screen, low >= medium, medium >= high, high >= ultra]).toEqual([
				screen,
				true,
				true,
				true,
			]);
		}
		// A dense screen thins High's plants at the size that a plain one does.
		expect(sizes(2)[2]).toBe(sizes(1)[2] as number);
	});

	it('draws the depth prepass on WebGL2 at every preset, and on no other GPU path (D-43)', () => {
		const rows = ROWS.filter((row) => row.setting.webgl2).map((row) => row.name);
		expect(rows).toEqual(['contactShadowSteps', 'depthPrepass']);
		for (const preset of QUALITY_PRESETS) {
			expect(presetValue('depthPrepass', preset, 'webgl2')).toBe(true);
			for (const tier of ['webgpu', 'webgpu-compat', undefined] as const)
				expect(presetValue('depthPrepass', preset, tier)).toBe(false);
		}
		const docs = ROWS.find((row) => row.name === 'depthPrepass');
		expect(docs?.values).toEqual(QUALITY_PRESETS.map(() => 'no (WebGL2: yes)'));
	});

	it('orders each list of choices from the lightest to the heaviest', () => {
		expect(QUALITY_SETTINGS.antialias.values).toEqual(['none', 'fxaa', 'msaa']);
		expect(QUALITY_SETTINGS.shadowMapSize.values).toEqual([512, 1024, 2048, 4096]);
		expect(QUALITY_SETTINGS.shadowFilter.values).toEqual([1, 3, 5]);
	});

	it('keeps every preset within the portable GPU budget', () => {
		// The largest 2D texture that every WebGPU device offers: compatibility mode's 4096 texels.
		for (const size of QUALITY_SETTINGS.shadowMapSize.values)
			expect(size).toBeLessThanOrEqual(4096);
		// A texture array holds the cascades, and every device allows 256 layers.
		expect(QUALITY_SETTINGS.shadowCascades.values.max).toBeLessThanOrEqual(256);
		// WebGPU samplers take an anisotropy of at most 16.
		expect(QUALITY_SETTINGS.maxAnisotropy.values.max).toBe(16);
		// The render scale draws into a corner of targets made at the full size, never past it.
		expect(QUALITY_SETTINGS.minRenderScale.values.max).toBe(1);
		expect(QUALITY_SETTINGS.maxRenderScale.values.max).toBe(1);
	});

	it('keeps each setting in one table: applied or planned', () => {
		for (const name of Object.keys(PLANNED_SETTINGS)) expect(name in QUALITY_SETTINGS).toBe(false);
		expect(ROWS.filter((row) => row.built).map((row) => row.name)).toEqual([
			'maxPixelRatio',
			'minPixelRatio',
			'minRenderScale',
			'maxRenderScale',
			'antialias',
			'momentTransparency',
			'shadowCascades',
			'shadowMapSize',
			'shadowFilter',
			'softShadowSamples',
			'landShadowSteps',
			'farCascadeInterval',
			'followMovingCasters',
			'keepStillShadows',
			'farAnimationInterval',
			'shadowCascadeBlend',
			'castShadows',
			'shadowTiles',
			'shadowTileSize',
			'heroTileSize',
			'pointLightShadows',
			'bloomSize',
			'bloom',
			'aoScale',
			'contactShadowSteps',
			'dofSamples',
			'motionBlurSamples',
			'subsurfaceSamples',
			'ssrScale',
			'ssrSteps',
			'bounceRays',
			'exposureMeter',
			'fogSlices',
			'reflectionScale',
			'probeSize',
			'areaLights',
			'lightFit',
			'lodThreshold',
			'lodShadowThreshold',
			'cardThinning',
			'cardPixelRatio',
			'lodFade',
			'physicalSky',
			'cloudSteps',
			'governor',
			'governorLevels',
			'depthPrepass',
			'gpuOcclusion',
			'morphTargets',
			'softwareOcclusion',
			'parallax',
			'softParticles',
			'maxAnisotropy',
			'uploadBytesPerFrame',
			'textureMemoryMiB',
			'geometryMemoryMiB',
			'shadowMemoryMiB',
			'maxPixels',
			'memoryMaximumMiB',
		]);
	});

	it('takes memory maxima from 256 MiB to the 4 GiB that the threaded core declares', () => {
		expect(QUALITY_SETTINGS.memoryMaximumMiB.values).toEqual({ min: 256, max: 4096, whole: true });
		expect([MIN_MAXIMUM_MIB, MAX_MAXIMUM_MIB]).toEqual([256, 4096]);
	});

	it('asks for no more than 1 GiB of memory on any preset until a 4 GB iPad has run the memory plan (D-04)', () => {
		for (const mib of QUALITY_SETTINGS.memoryMaximumMiB.presets)
			expect(mib).toBeLessThanOrEqual(DEFAULT_MAXIMUM_MIB);
	});

	it('lets a sketch read the settings that are fixed after the load, and change the live ones', () => {
		expect(sameNames).toBe(true);
		expect(SKETCH_SETTINGS).toEqual([
			'maxPixelRatio',
			'minPixelRatio',
			'minRenderScale',
			'maxRenderScale',
			'maxAnisotropy',
			'textureMemoryMiB',
			'geometryMemoryMiB',
			'shadowMemoryMiB',
			'maxPixels',
			'uploadBytesPerFrame',
			'shadowFilter',
			'softShadowSamples',
			'landShadowSteps',
			'farCascadeInterval',
			'followMovingCasters',
			'keepStillShadows',
			'farAnimationInterval',
			'shadowCascadeBlend',
			'castShadows',
			'bloomSize',
			'bloom',
			'aoScale',
			'contactShadowSteps',
			'dofSamples',
			'motionBlurSamples',
			'subsurfaceSamples',
			'ssrScale',
			'ssrSteps',
			'bounceRays',
			'exposureMeter',
			'fogSlices',
			'reflectionScale',
			'probeSize',
			'areaLights',
			'softParticles',
			'lodThreshold',
			'lodShadowThreshold',
			'cardThinning',
			'cardPixelRatio',
			'lodFade',
			'physicalSky',
			'cloudSteps',
			'softwareOcclusion',
			'parallax',
			'governor',
			'governorLevels',
			'antialias',
			'shadowCascades',
			'shadowMapSize',
			'shadowTiles',
			'shadowTileSize',
			'heroTileSize',
			'pointLightShadows',
			'momentTransparency',
			'depthPrepass',
			'gpuOcclusion',
			'lightFit',
			'morphTargets',
		]);
		expect(LIVE_SETTINGS).toEqual([
			'maxPixelRatio',
			'minPixelRatio',
			'minRenderScale',
			'maxRenderScale',
			'maxAnisotropy',
			'textureMemoryMiB',
			'geometryMemoryMiB',
			'shadowMemoryMiB',
			'maxPixels',
			'uploadBytesPerFrame',
			'shadowFilter',
			'softShadowSamples',
			'landShadowSteps',
			'farCascadeInterval',
			'followMovingCasters',
			'keepStillShadows',
			'farAnimationInterval',
			'shadowCascadeBlend',
			'castShadows',
			'bloomSize',
			'bloom',
			'aoScale',
			'contactShadowSteps',
			'dofSamples',
			'motionBlurSamples',
			'subsurfaceSamples',
			'ssrScale',
			'ssrSteps',
			'bounceRays',
			'exposureMeter',
			'fogSlices',
			'reflectionScale',
			'probeSize',
			'areaLights',
			'softParticles',
			'lodThreshold',
			'lodShadowThreshold',
			'cardThinning',
			'cardPixelRatio',
			'lodFade',
			'physicalSky',
			'cloudSteps',
			'softwareOcclusion',
			'parallax',
			'governor',
			'governorLevels',
			'depthPrepass',
			'lightFit',
		]);
	});

	it('takes FXAA on each preset that the engine picks, and MSAA on Ultra alone (D-556)', () => {
		expect(QUALITY_SETTINGS.antialias.presets).toEqual(['fxaa', 'fxaa', 'fxaa', 'msaa']);
		expect(QUALITY_SETTINGS.antialias.changes).toBe('preset');
	});

	it('names every setting and prints every value in the docs', () => {
		expect(ROWS.map((row): string => row.name).sort()).toEqual(
			[...Object.keys(QUALITY_SETTINGS), ...Object.keys(PLANNED_SETTINGS)].sort(),
		);
		for (const { name, label, values } of ROWS) {
			expect([name, label.length > 0]).toEqual([name, true]);
			for (const text of values) expect(text).not.toMatch(/undefined|NaN/);
		}
		expect(Object.keys(SETTING_DOCS)).toEqual(ROWS.map((row) => row.name));
	});
});

describe('capPixels', () => {
	it('draws fewer pixels at Low on a tablet with little memory', () => {
		const low = capPixels(presetSettings('low'), {}, 'low', true);
		expect([low.maxPixelRatio, low.minPixelRatio]).toEqual([1, SMALL_TABLET_MIN_PIXEL_RATIO]);
		expect(capPixels(presetSettings('low'), {}, 'low', false)).toEqual(presetSettings('low'));
		// A scene that shows room above Low takes the pixels of the preset that it earned.
		expect(capPixels(presetSettings('medium'), {}, 'medium', true)).toEqual(
			presetSettings('medium'),
		);
	});

	it("keeps the page's own pixel ratio settings", () => {
		const cap = { maxPixelRatio: 1.5 };
		expect(capPixels(presetSettings('low', cap), cap, 'low', true)).toEqual(
			presetSettings('low', cap),
		);
		const floor = { minPixelRatio: 0.75 };
		const low = capPixels(presetSettings('low', floor), floor, 'low', true);
		expect([low.maxPixelRatio, low.minPixelRatio]).toEqual([1, 0.75]);
	});

	it('starts the lowest tier at the same picture on the smaller canvas, with room below it', () => {
		const start = lowestTierSettings('webgpu', true);
		expect([start.minRenderScale, start.maxRenderScale]).toEqual([LOWEST_TIER_SCALE, 0.5]);
		expect(lowestTierSettings('webgpu').maxRenderScale).toBe(LOWEST_TIER_SCALE);
		// The pixel floor leaves the tier its whole range, and Low's own floor stays at half.
		const low = capPixels(presetSettings('low'), {}, 'low', true);
		expect(low.minPixelRatio).toBeLessThanOrEqual(LOWEST_TIER_SCALE * low.maxPixelRatio);
		expect(low.minRenderScale).toBe(0.5);
	});

	it('draws the depth prepass in the lowest tier on such a tablet, on WebGPU alone', () => {
		expect(lowestTierSettings('webgpu', true).depthPrepass).toBe(true);
		expect(lowestTierSettings('webgpu').depthPrepass).toBeUndefined();
		expect(lowestTierSettings('webgl2', true).depthPrepass).toBe(false);
	});

	it("keeps the page's own pixel ratio and depth prepass in that start", () => {
		// The page's own ratio leaves the canvas whole, so the scale starts at the tier's floor.
		const whole = lowestTierSettings('webgpu', true, { maxPixelRatio: 2 });
		expect(whole.maxRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(whole.depthPrepass).toBe(true);
		const plain = lowestTierSettings('webgpu', true, { depthPrepass: false });
		expect([plain.maxRenderScale, plain.depthPrepass]).toEqual([0.5, undefined]);
	});
});

describe('the fixed limits', () => {
	it('gives Low, Medium and High one number for each cost, and Ultra none', () => {
		expect(LIMIT_SETTINGS).toEqual([
			'textureMemoryMiB',
			'geometryMemoryMiB',
			'shadowMemoryMiB',
			'maxPixels',
		]);
		for (const name of LIMIT_SETTINGS) {
			const limits = QUALITY_PRESETS.map((preset) => presetLimit(name, preset));
			expect(limits[3]).toBe(Number.POSITIVE_INFINITY);
			for (let k = 0; k < 3; k++) {
				expect(Number.isInteger(limits[k])).toBe(true);
				expect(limits[k]).toBeLessThan(limits[k + 1] as number);
			}
		}
		const textures = QUALITY_PRESETS.map((preset) => presetLimit('textureMemoryMiB', preset));
		expect(textures.slice(0, 3)).toEqual([256, 512, 1024]);
	});

	it("cuts a value past the preset's limit, and keeps one below it", () => {
		for (const name of LIMIT_SETTINGS) {
			const limit = presetLimit(name, 'high');
			for (const [asked, held] of [
				[limit * 4, limit],
				[Number.POSITIVE_INFINITY, limit],
				[limit, limit],
				[limit / 2, limit / 2],
			] as const) {
				const own = { [name]: asked };
				const settings = holdLimits(presetSettings('high', own), 'high');
				expect(settings[name]).toBe(held);
				const free = holdLimits(presetSettings('ultra', own), 'ultra');
				expect(free[name]).toBe(asked);
			}
		}
	});

	it('holds a phone or a tablet to its own texture memory on every preset', () => {
		const held = (preset: QualityPreset, own: { textureMemoryMiB?: number } = {}) =>
			holdLimits(presetSettings(preset, own), preset, { textureCapMiB: 1008 }).textureMemoryMiB;
		expect(QUALITY_PRESETS.map((preset) => held(preset))).toEqual([256, 512, 1008, 1008]);
		expect(held('ultra', { textureMemoryMiB: 4096 })).toBe(1008);
		expect(held('ultra', { textureMemoryMiB: 600 })).toBe(600);
	});

	it('raises a limit on every preset whose own is lower, and no other limit', () => {
		const raised = { geometryMemoryMiB: 400 };
		const own = QUALITY_PRESETS.map((preset) => presetLimit('geometryMemoryMiB', preset));
		expect(own).toEqual([128, 256, 512, Number.POSITIVE_INFINITY]);
		expect(
			QUALITY_PRESETS.map((preset) => presetLimit('geometryMemoryMiB', preset, { raised })),
		).toEqual([400, 400, 512, Number.POSITIVE_INFINITY]);
		for (const preset of QUALITY_PRESETS)
			for (const name of LIMIT_SETTINGS)
				if (name !== 'geometryMemoryMiB')
					expect(presetLimit(name, preset, { raised })).toBe(presetLimit(name, preset));
	});

	it('gives a page the whole of a raised limit, and still cuts a larger setting to it', () => {
		const caps = { raised: { textureMemoryMiB: 1536, shadowMemoryMiB: 400 } };
		const high = (options: Partial<QualitySettings>, on = caps) =>
			checkedSettings('high', 'high', options, 'webgpu', on);
		expect(high({})).toMatchObject({
			textureMemoryMiB: 1536,
			geometryMemoryMiB: 512,
			shadowMemoryMiB: 400,
			maxPixels: 6016 * 3384,
		});
		expect(high({ textureMemoryMiB: 4096 }).textureMemoryMiB).toBe(1536);
		expect(high({ textureMemoryMiB: 300 }).textureMemoryMiB).toBe(300);
		// Phones and tablets keep their texture memory, and take the others.
		expect(high({}, { ...caps, textureCapMiB: 1008 } as typeof caps)).toMatchObject({
			textureMemoryMiB: 1008,
			shadowMemoryMiB: 400,
		});
		// Without the raise, no option passes the preset's own number.
		expect(high({ textureMemoryMiB: 4096 }, {} as typeof caps).textureMemoryMiB).toBe(1024);
	});

	it('sends no limit to the core as 0, and reads it back', () => {
		expect(limitKiB(Number.POSITIVE_INFINITY)).toBe(0);
		expect(limitKiB(256)).toBe(256 * 1024);
		expect(limitBytes(0)).toBe(Number.POSITIVE_INFINITY);
		expect(limitBytes(1024)).toBe(1024);
	});

	it("holds each preset's own shadow maps", () => {
		for (const preset of ['low', 'medium', 'high'] as const) {
			const { shadowCascades, shadowMapSize, shadowTiles, shadowTileSize, ...rest } =
				presetSettings(preset);
			const { heroTileSize, shadowMemoryMiB } = rest;
			// A cascade stores 16-bit depth, and a tile 32-bit depth.
			const cascades = shadowCascades * shadowMapSize ** 2 * 2;
			const tiles = shadowTiles * shadowTileSize ** 2 * 4;
			expect((cascades + tiles) / MIB).toBeLessThanOrEqual(shadowMemoryMiB);
			// A hero shadow gives every layer its size. It fits beside two spot lights.
			const layers = (1 + 2) * Math.max(heroTileSize, shadowTileSize) ** 2 * 4;
			expect((cascades + layers) / MIB).toBeLessThanOrEqual(shadowMemoryMiB);
			// High also holds a light's own four cascades of 4,096 texels, and 13 lamps beside a hero.
			if (preset !== 'high') continue;
			expect((4 * 4096 ** 2 * 2 + tiles) / MIB).toBeLessThanOrEqual(shadowMemoryMiB);
			expect((cascades + (layers / 3) * 14) / MIB).toBeLessThanOrEqual(shadowMemoryMiB);
			expect((cascades + (layers / 3) * 15) / MIB).toBeGreaterThan(shadowMemoryMiB);
		}
	});
});

describe('presetSettings', () => {
	it("gives a sketch each preset's values", () => {
		const full = {
			maxRenderScale: 1,
			governor: false,
			governorLevels: true,
			depthPrepass: false,
			momentTransparency: false,
			castShadows: true,
			bloom: true,
		};
		expect(presetSettings('low')).toEqual({
			maxPixelRatio: 1.5,
			minPixelRatio: 0,
			minRenderScale: 0.5,
			...full,
			bloomSize: 64,
			aoScale: 0,
			dofSamples: 0,
			motionBlurSamples: 6,
			exposureMeter: 'downsample',
			fogSlices: 0,
			contactShadowSteps: 0,
			subsurfaceSamples: 0,
			ssrScale: 0,
			ssrSteps: 16,
			bounceRays: 0,
			reflectionScale: 0.25,
			probeSize: 128,
			areaLights: 4,
			softParticles: false,
			lodThreshold: 2,
			lodShadowThreshold: 1,
			cardThinning: 12,
			cardPixelRatio: 1,
			lodFade: false,
			physicalSky: false,
			cloudSteps: 0,
			softwareOcclusion: false,
			parallax: false,
			shadowFilter: 3,
			softShadowSamples: 0,
			landShadowSteps: 0,
			farCascadeInterval: 4,
			followMovingCasters: true,
			keepStillShadows: false,
			farAnimationInterval: 4,
			shadowCascadeBlend: 0.1,
			maxAnisotropy: 2,
			textureMemoryMiB: 256,
			geometryMemoryMiB: 128,
			shadowMemoryMiB: 16,
			maxPixels: 3686400,
			uploadBytesPerFrame: 2 * MIB,
			antialias: 'fxaa',
			shadowCascades: 2,
			shadowMapSize: 1024,
			shadowTiles: 4,
			shadowTileSize: 512,
			heroTileSize: 1024,
			pointLightShadows: false,
			gpuOcclusion: false,
			lightFit: false,
			morphTargets: 8,
		});
		expect(presetSettings('medium')).toEqual({
			maxPixelRatio: 2,
			minPixelRatio: 0,
			minRenderScale: 0.6,
			...full,
			bloomSize: 512,
			aoScale: 0,
			dofSamples: 22,
			motionBlurSamples: 10,
			exposureMeter: 'histogram',
			fogSlices: 32,
			contactShadowSteps: 0,
			subsurfaceSamples: 0,
			ssrScale: 0.25,
			ssrSteps: 24,
			bounceRays: 0,
			reflectionScale: 0.5,
			probeSize: 256,
			areaLights: 8,
			softParticles: true,
			lodThreshold: 1,
			lodShadowThreshold: 1,
			cardThinning: 12,
			cardPixelRatio: 2,
			lodFade: true,
			physicalSky: true,
			cloudSteps: 0,
			softwareOcclusion: false,
			parallax: true,
			shadowFilter: 5,
			softShadowSamples: 16,
			landShadowSteps: 20,
			farCascadeInterval: 3,
			followMovingCasters: true,
			keepStillShadows: false,
			farAnimationInterval: 4,
			shadowCascadeBlend: 0.1,
			maxAnisotropy: 4,
			textureMemoryMiB: 512,
			geometryMemoryMiB: 256,
			shadowMemoryMiB: 72,
			maxPixels: 8294400,
			uploadBytesPerFrame: 4 * MIB,
			antialias: 'fxaa',
			shadowCascades: 3,
			shadowMapSize: 2048,
			shadowTiles: 8,
			shadowTileSize: 512,
			heroTileSize: 2048,
			pointLightShadows: false,
			gpuOcclusion: false,
			lightFit: true,
			morphTargets: 16,
		});
		expect(presetSettings('high')).toEqual({
			maxPixelRatio: 2,
			minPixelRatio: 0,
			minRenderScale: 0.75,
			...full,
			bloomSize: 512,
			aoScale: 0.5,
			dofSamples: 43,
			motionBlurSamples: 16,
			exposureMeter: 'histogram',
			fogSlices: 64,
			contactShadowSteps: 8,
			subsurfaceSamples: 17,
			ssrScale: 0.5,
			ssrSteps: 48,
			bounceRays: 4,
			reflectionScale: 0.5,
			probeSize: 256,
			areaLights: 16,
			softParticles: true,
			lodThreshold: 1,
			lodShadowThreshold: 1,
			cardThinning: 12,
			cardPixelRatio: 2,
			lodFade: true,
			physicalSky: true,
			cloudSteps: 32,
			softwareOcclusion: false,
			parallax: true,
			shadowFilter: 5,
			softShadowSamples: 24,
			landShadowSteps: 24,
			farCascadeInterval: 2,
			followMovingCasters: true,
			keepStillShadows: true,
			farAnimationInterval: 2,
			shadowCascadeBlend: 0.1,
			maxAnisotropy: 8,
			textureMemoryMiB: 1024,
			geometryMemoryMiB: 512,
			shadowMemoryMiB: 256,
			maxPixels: 20358144,
			uploadBytesPerFrame: 8 * MIB,
			antialias: 'fxaa',
			shadowCascades: 3,
			shadowMapSize: 2048,
			shadowTiles: 16,
			shadowTileSize: 1024,
			heroTileSize: 2048,
			pointLightShadows: true,
			gpuOcclusion: true,
			lightFit: true,
			morphTargets: 32,
		});
		expect(presetSettings('ultra')).toEqual({
			maxPixelRatio: Number.POSITIVE_INFINITY,
			minPixelRatio: 0,
			minRenderScale: 1,
			...full,
			bloomSize: 512,
			aoScale: 0.5,
			dofSamples: 71,
			motionBlurSamples: 24,
			exposureMeter: 'histogram',
			fogSlices: 96,
			contactShadowSteps: 16,
			subsurfaceSamples: 25,
			ssrScale: 0.5,
			ssrSteps: 64,
			bounceRays: 8,
			reflectionScale: 1,
			probeSize: 256,
			areaLights: 32,
			softParticles: true,
			lodThreshold: 1,
			lodShadowThreshold: 1,
			cardThinning: 12,
			cardPixelRatio: 1,
			lodFade: true,
			physicalSky: true,
			cloudSteps: 48,
			softwareOcclusion: false,
			parallax: true,
			shadowFilter: 5,
			softShadowSamples: 32,
			landShadowSteps: 32,
			farCascadeInterval: 2,
			followMovingCasters: true,
			keepStillShadows: true,
			farAnimationInterval: 1,
			shadowCascadeBlend: 0.1,
			maxAnisotropy: 16,
			textureMemoryMiB: Number.POSITIVE_INFINITY,
			geometryMemoryMiB: Number.POSITIVE_INFINITY,
			shadowMemoryMiB: Number.POSITIVE_INFINITY,
			maxPixels: Number.POSITIVE_INFINITY,
			uploadBytesPerFrame: 16 * MIB,
			antialias: 'msaa',
			shadowCascades: 4,
			shadowMapSize: 4096,
			shadowTiles: 24,
			shadowTileSize: 1024,
			heroTileSize: 4096,
			pointLightShadows: true,
			gpuOcclusion: true,
			lightFit: true,
			morphTargets: 64,
		});
	});

	it('floors a scene at one device pixel per CSS pixel where the page caps the ratio below the preset', () => {
		const floor = (preset: QualityPreset, options: Partial<QualitySettings>) =>
			presetSettings(preset, options).minPixelRatio;
		expect(floor('low', { maxPixelRatio: 1 })).toBe(1);
		expect(floor('medium', { maxPixelRatio: 1.5 })).toBe(1);
		// A cap below one keeps the canvas that the page asked for.
		expect(floor('low', { maxPixelRatio: 0.75 })).toBe(0.75);
		// A cap at the preset's own value or above it takes no pixels that the preset gives.
		expect(floor('low', { maxPixelRatio: 1.5 })).toBe(0);
		expect(floor('low', { maxPixelRatio: 2 })).toBe(0);
		expect(floor('low', {})).toBe(0);
		// The page's own floor wins, and 0 takes the default off.
		expect(floor('low', { maxPixelRatio: 1, minPixelRatio: 0 })).toBe(0);
		expect(floor('low', { minPixelRatio: 1.25 })).toBe(1.25);
	});

	it("takes the page's option over the preset's value", () => {
		expect(presetSettings('low', { maxPixelRatio: 3 }).maxPixelRatio).toBe(3);
		expect(presetSettings('high', { maxPixelRatio: undefined }).maxPixelRatio).toBe(2);
		expect(presetSettings('high', { antialias: 'none' }).antialias).toBe('none');
		expect(presetSettings('ultra', { shadowTiles: 0 }).shadowTiles).toBe(0);
		expect(presetSettings('low', { shadowTileSize: 2048 }).shadowTileSize).toBe(2048);
		expect(presetSettings('low', { pointLightShadows: true }).pointLightShadows).toBe(true);
		expect(presetSettings('low', { shadowCascades: 4 }).shadowCascades).toBe(4);
		expect(presetSettings('ultra', { shadowMapSize: 512 }).shadowMapSize).toBe(512);
	});

	it("gives WebGL2 its own values, which the page's option replaces", () => {
		for (const preset of QUALITY_PRESETS) {
			const webgl2 = presetSettings(preset, {}, 'webgl2');
			expect(webgl2).toEqual({
				...presetSettings(preset),
				depthPrepass: true,
				contactShadowSteps: presetValue('contactShadowSteps', preset, 'webgl2'),
				bounceRays: presetValue('bounceRays', preset, 'webgl2'),
			});
			expect(presetSettings(preset, {}, 'webgpu')).toEqual(presetSettings(preset));
			expect(presetSettings(preset, { depthPrepass: false }, 'webgl2').depthPrepass).toBe(false);
			expect(presetSettings(preset, { depthPrepass: true }, 'webgpu').depthPrepass).toBe(true);
		}
		// A check's step takes every WebGL2 value of the new preset, except what the start fixed.
		for (const from of QUALITY_PRESETS)
			for (const to of QUALITY_PRESETS)
				expect(checkedSettings(from, to, {}, 'webgl2')).toEqual({
					...presetSettings(to, {}, 'webgl2'),
					gpuOcclusion: presetValue('gpuOcclusion', from, 'webgl2'),
				});
	});

	it("reads one setting's value on a preset", () => {
		expect(presetValue('maxPixelRatio', 'low')).toBe(1.5);
		expect(presetValue('maxAnisotropy', 'ultra')).toBe(16);
		expect(presetValue('memoryMaximumMiB', 'high')).toBe(1024);
	});
});

describe('checkSettings', () => {
	it('takes the settings that a sketch can change, with values that they take', () => {
		for (const maxPixelRatio of [0.5, 1, 2.75, 3, Number.POSITIVE_INFINITY])
			expect(() => checkSettings('quality.set()', { maxPixelRatio })).not.toThrow();
		for (const maxAnisotropy of [1, 3, 16])
			expect(() => checkSettings('quality.set()', { maxAnisotropy })).not.toThrow();
		for (const uploadBytesPerFrame of [64 * 1024, 5_000_000, 64 * MIB])
			expect(() => checkSettings('quality.set()', { uploadBytesPerFrame })).not.toThrow();
		expect(() => checkSettings('quality.set()', {})).not.toThrow();
		expect(() => checkSettings('quality.set()', { maxPixelRatio: undefined })).not.toThrow();
	});

	it('refuses a value that the setting does not take, with E1213', () => {
		for (const bad of [0, 0.25, -2, Number.NaN, '2', null, true]) {
			expect(() => checkSettings('quality.set()', { maxPixelRatio: bad })).toThrow('E1213');
		}
		expect(() => checkSettings('quality.set()', { maxPixelRatio: 0 })).toThrow(
			'E1213: quality.set() got maxPixelRatio 0, which is not a number from 0.5 up.',
		);
		expect(() => checkSettings('quality.set()', { maxPixelRatio: '2' })).toThrow(
			'E1213: quality.set() got maxPixelRatio "2", which is not a number from 0.5 up.',
		);
		for (const bad of [0, 1.5, 17]) {
			expect(() => checkSettings('quality.set()', { maxAnisotropy: bad })).toThrow(
				`E1213: quality.set() got maxAnisotropy ${bad}, which is not a whole number from 1 to 16.`,
			);
		}
		for (const bad of [1024, 64 * MIB + 1, 100_000.5]) {
			expect(() => checkSettings('quality.set()', { uploadBytesPerFrame: bad })).toThrow(
				`E1213: quality.set() got uploadBytesPerFrame ${bad}, which is not a whole number from 65536 to 67108864.`,
			);
		}
	});

	it('refuses a setting that the call does not take, with E1213, and names those it takes', () => {
		expect(() =>
			checkSettings('quality.set()', { sunShadows: { cascades: 2 } }, LIVE_SETTINGS),
		).toThrow(
			'E1213: quality.set() got "sunShadows", which is not a setting it takes. It takes maxPixelRatio, minPixelRatio, minRenderScale, maxRenderScale, maxAnisotropy, textureMemoryMiB, geometryMemoryMiB, shadowMemoryMiB, maxPixels, uploadBytesPerFrame, shadowFilter, softShadowSamples, landShadowSteps, farCascadeInterval, followMovingCasters, keepStillShadows, farAnimationInterval, shadowCascadeBlend, castShadows, bloomSize, bloom, aoScale, contactShadowSteps, dofSamples, motionBlurSamples, subsurfaceSamples, ssrScale, ssrSteps, bounceRays, exposureMeter, fogSlices, reflectionScale, probeSize, areaLights, softParticles, lodThreshold, lodShadowThreshold, cardThinning, cardPixelRatio, lodFade, physicalSky, cloudSteps, softwareOcclusion, parallax, governor, governorLevels, depthPrepass or lightFit.',
		);
		// A setting whose feature is not built yet, and one that is fixed before the engine loads.
		expect(() => checkSettings('quality.set()', { shadowCascades: 2 }, LIVE_SETTINGS)).toThrow(
			'E1213',
		);
		expect(() => checkSettings('quality.set()', { memoryMaximumMiB: 512 })).toThrow('E1213');
	});

	it('says where a setting that quality.set never takes comes from', () => {
		expect(() => checkSettings('quality.set()', { gpuOcclusion: true }, LIVE_SETTINGS)).toThrow(
			'E1213: quality.set() got gpuOcclusion, which is fixed when the engine starts.',
		);
		expect(() => checkSettings('quality.set()', { antialias: 'fxaa' }, LIVE_SETTINGS)).toThrow(
			'E1213: quality.set() got antialias, which changes only with the preset. Set it with the antialias option of createEngine().',
		);
		// The page's options take it, each mode and nothing else.
		for (const antialias of ['none', 'fxaa', 'msaa'])
			expect(() => checkSettings('createEngine()', { antialias })).not.toThrow();
		expect(() => checkSettings('createEngine()', { antialias: 'smaa' })).toThrow(
			`E1213: createEngine() got antialias "smaa", which is not 'none', 'fxaa' or 'msaa'.`,
		);
	});

	it('refuses a call that gets no object of settings, with E1213', () => {
		for (const bad of [null, undefined, 2, 'fast'])
			expect(() => checkSettings('quality.set()', bad as unknown as object)).toThrow('E1213');
	});
});

describe('describeValues', () => {
	it('names the values of each kind of setting in words', () => {
		expect(describeValues({ min: 0.5, max: Number.POSITIVE_INFINITY })).toBe(
			'a number from 0.5 up',
		);
		expect(describeValues({ min: 1, max: 16, whole: true })).toBe('a whole number from 1 to 16');
		expect(describeValues('flag')).toBe('true or false');
		expect(describeValues(['none', 'fxaa', 'msaa'])).toBe("'none', 'fxaa' or 'msaa'");
		expect(describeValues([3, 5])).toBe('3 or 5');
	});
});

describe('presetOption', () => {
	it('takes auto, or the name of a preset', () => {
		expect(presetOption(undefined)).toBe('auto');
		expect(presetOption('auto')).toBe('auto');
		for (const preset of QUALITY_PRESETS) expect(presetOption(preset)).toBe(preset);
	});

	it('refuses any other value, with E1213', () => {
		expect(() => presetOption('Ultra')).toThrow(
			`E1213: createEngine() got the preset "Ultra", which is not 'auto', 'low', 'medium', 'high' or 'ultra'.`,
		);
		for (const bad of ['epic', '', 2, null]) expect(() => presetOption(bad)).toThrow('E1213');
	});
});

describe('targetFpsOption', () => {
	it('takes display or a whole number from 1 up, and nothing for no setting', () => {
		expect(targetFpsOption(undefined)).toBeUndefined();
		expect(targetFpsOption('display')).toBe('display');
		for (const fps of [1, 30, 120, 144]) expect(targetFpsOption(fps)).toBe(fps);
	});

	it('refuses any other value, with E1213', () => {
		expect(() => targetFpsOption('max')).toThrow(
			`E1213: createEngine() got "max" for targetFps, which is not 'display' or a whole number from 1 up.`,
		);
		for (const bad of [0, -60, 59.94, Number.POSITIVE_INFINITY, Number.NaN, '120', null])
			expect(() => targetFpsOption(bad)).toThrow('E1213');
	});
});

describe('presetArgument', () => {
	it("takes the name of a preset or 'auto', and refuses any other value with E1213", () => {
		for (const preset of ['auto', ...QUALITY_PRESETS])
			expect(presetArgument(preset) as string).toBe(preset);
		expect(() => presetArgument('epic')).toThrow(
			`E1213: quality.setPreset() got the preset "epic", which is not 'auto', 'low', 'medium', 'high' or 'ultra'.`,
		);
		for (const bad of ['Ultra', '', 2, null, undefined])
			expect(() => presetArgument(bad)).toThrow('E1213');
	});
});

describe('LIVE_SETTINGS', () => {
	it('holds the settings that change during play, which quality.set takes', () => {
		for (const name of LIVE_SETTINGS) expect(QUALITY_SETTINGS[name].changes).toBe('live');
		for (const name of SKETCH_SETTINGS)
			if (QUALITY_SETTINGS[name].changes === 'live') expect(LIVE_SETTINGS).toContain(name);
	});
});

describe('lowered', () => {
	it('lowers a preset by a number of steps, down to Low', () => {
		expect(lowered('ultra', 1)).toBe('high');
		expect(lowered('medium', 1)).toBe('low');
		expect(lowered('low', 1)).toBe('low');
		expect(lowered('high', 5)).toBe('low');
	});
});

describe('the lowest quality tier', () => {
	it("fixes the render scale at a third and turns bloom off on every GPU path, and keeps the sun's shadows", () => {
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const) {
			const settings = lowestTierSettings(tier);
			expect([tier, settings.minRenderScale]).toEqual([tier, LOWEST_TIER_SCALE]);
			expect([tier, settings.maxRenderScale]).toEqual([tier, LOWEST_TIER_SCALE]);
			expect([tier, settings.castShadows]).toEqual([tier, undefined]);
			expect([tier, settings.bloom]).toEqual([tier, false]);
		}
	});

	it('cuts the settings without raising a floor that is lower than its own', () => {
		const cuts = lowestTierCuts('webgl2', 0.4);
		expect(cuts.minRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(cuts.castShadows).toBeUndefined();
		expect(cuts.bloom).toBe(false);
		expect(cuts.reflectionScale).toBe(LOWEST_TIER_REFLECTION);
		expect(cuts).toMatchObject({
			shadowFilter: 1,
			farCascadeInterval: 8,
			followMovingCasters: false,
			lodThreshold: 16,
			cardThinning: 64,
			lodShadowThreshold: 16,
		});
		expect(cuts.depthPrepass).toBe(false);
		expect(lowestTierCuts('webgpu', 0.25).minRenderScale).toBe(0.25);
		expect(lowestTierCuts('webgpu').depthPrepass).toBeUndefined();
	});

	it('names the settings that it gives back', () => {
		const settings = presetSettings('low');
		expect(tierRestoreSettings(settings)).toEqual({
			minRenderScale: settings.minRenderScale,
			maxRenderScale: settings.maxRenderScale,
			bloom: settings.bloom,
			reflectionScale: settings.reflectionScale,
			shadowFilter: settings.shadowFilter,
			farCascadeInterval: settings.farCascadeInterval,
			followMovingCasters: settings.followMovingCasters,
			lodThreshold: settings.lodThreshold,
			cardThinning: settings.cardThinning,
			lodShadowThreshold: settings.lodShadowThreshold,
			depthPrepass: settings.depthPrepass,
		});
	});

	it('turns the depth prepass off on WebGL2 alone, where every preset draws it', () => {
		expect(lowestTierSettings('webgl2').depthPrepass).toBe(false);
		expect(lowestTierSettings('webgpu').depthPrepass).toBeUndefined();
		expect(lowestTierSettings('webgpu-compat').depthPrepass).toBeUndefined();
	});

	it("gives the four presets their old look, with the sun's cast shadows and bloom on", () => {
		for (const preset of QUALITY_PRESETS) {
			expect(presetValue('castShadows', preset)).toBe(true);
			expect(presetValue('bloom', preset)).toBe(true);
		}
	});

	it('starts a sketch in the tier through its options, which every preset keeps', () => {
		const tier = lowestTierSettings('webgl2');
		const settings = presetSettings('low', tier, 'webgl2');
		expect(settings.minRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(settings.maxRenderScale).toBe(LOWEST_TIER_SCALE);
		expect(settings.castShadows).toBe(true);
		expect(settings.bloom).toBe(false);
		expect(settings.depthPrepass).toBe(false);
		expect(checkedSettings('low', 'low', tier, 'webgl2')).toEqual(settings);
	});
});

describe('drawsHdrLight', () => {
	type Facts = Parameters<typeof drawsHdrLight>[0];
	/** A scene at `preset` on `tier`, with a material that scatters and no light probe grid. */
	const facts = (preset: QualityPreset, tier: Tier, more: Partial<Facts> = {}): Facts => ({
		settings: presetSettings(preset, {}, tier),
		preset,
		chose: () => false,
		probeGrid: false,
		screenLight: true,
		debugView: false,
		scatters: true,
		...more,
	});

	it('is true on High and Ultra on WebGPU and WebGL2, whose bounce light and blur need HDR color', () => {
		for (const tier of ['webgpu', 'webgl2'] as const)
			for (const preset of ['high', 'ultra'] as const)
				expect([tier, preset, drawsHdrLight(facts(preset, tier))]).toEqual([tier, preset, true]);
	});

	it('is false at Low and Medium, which draw no bounce light on any GPU path (D-284)', () => {
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const)
			for (const preset of ['low', 'medium'] as const) {
				expect([tier, preset, drawsHdrLight(facts(preset, tier))]).toEqual([tier, preset, false]);
				expect(presetSettings(preset, {}, tier).bounceRays).toBe(0);
			}
	});

	it("is false where the light would draw nothing: a light probe grid replaces the bounce light, or the page left out the screen's light, and no material scatters", () => {
		expect(drawsHdrLight(facts('high', 'webgl2', { probeGrid: true }))).toBe(true);
		expect(drawsHdrLight(facts('high', 'webgl2', { scatters: false }))).toBe(true);
		expect(drawsHdrLight(facts('high', 'webgl2', { probeGrid: true, scatters: false }))).toBe(
			false,
		);
		expect(drawsHdrLight(facts('high', 'webgl2', { screenLight: false, scatters: false }))).toBe(
			false,
		);
	});

	it("is false for the bounce light while one of the core's debug views replaces the lit picture", () => {
		const view = facts('high', 'webgl2', { debugView: true });
		expect(drawsBounceLight(view)).toBe(false);
		expect(drawsHdrLight(view)).toBe(true);
		expect(drawsHdrLight({ ...view, scatters: false })).toBe(false);
	});

	it('is true at any preset where the page or the sketch gives the light itself', () => {
		const medium = facts('medium', 'webgpu-compat', {
			settings: presetSettings('medium', { bounceRays: 4 }),
		});
		expect(drawsHdrLight(medium)).toBe(false);
		expect(drawsHdrLight({ ...medium, chose: (name) => name === 'bounceRays' })).toBe(true);
	});
});

describe('fitTextureSize', () => {
	it("keeps each preset's shadow sizes where the device's textures hold them", () => {
		for (const name of ['shadowMapSize', 'heroTileSize', 'shadowTileSize'] as const)
			for (const preset of QUALITY_PRESETS) {
				const size = presetValue(name, preset, 'webgl2');
				expect(fitTextureSize(size, 4096)).toBe(size);
				expect(fitTextureSize(size, 0)).toBe(size);
			}
	});

	it("draws Ultra's maps at the largest size that a smaller device holds", () => {
		expect(fitTextureSize(4096, 2048)).toBe(2048);
		expect(fitTextureSize(4096, 3000)).toBe(2048);
		expect(fitTextureSize(1024, 2048)).toBe(1024);
	});
});
