import { beforeEach, describe, expect, it } from 'bun:test';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import {
	checkedSettings,
	LIVE_SETTINGS,
	LOWEST_TIER_SCALE,
	lowestTierSettings,
	presetSettings,
	type QualityPreset,
	type QualitySettingName,
	type QualitySettings,
	SKETCH_SETTINGS,
} from '../quality/presets';
import {
	LIVE_CHANGE,
	NO_CHANGE,
	type QualityBudgetOptions,
	type QualityStart,
	type QualityUpdate,
	RESTART_CHANGE,
	SketchQuality,
} from './quality';

// The page sets the table of fixes that ends each error's message before it can raise an error.
beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Medium's settings. */
const MEDIUM = presetSettings('medium');

/** A preset's settings after a switch from Medium, which keeps the settings fixed at the start. */
function fromMedium(
	preset: QualityPreset,
	options: Partial<QualitySettings> = {},
): QualitySettings {
	const start = Object.fromEntries(
		SKETCH_SETTINGS.filter((name) => !LIVE_SETTINGS.includes(name)).map((name) => [
			name,
			MEDIUM[name as keyof QualitySettings],
		]),
	) as Partial<QualitySettings>;
	return presetSettings(preset, { ...start, ...options });
}

/**
 * A sketch's quality API on Medium, with the page's options and highest preset from `start`, the
 * updates that it applied, the names that changed in each, and the times that it waited for a
 * restart's frame.
 */
function medium(start: Partial<QualityStart> = {}) {
	const applied: QualityUpdate[] = [];
	const changes: (readonly QualitySettingName[])[] = [];
	const settled = { count: 0 };
	let scale = 0.8;
	const quality = new SketchQuality(
		{ preset: 'medium', settings: MEDIUM, options: {}, highest: 'ultra', ...start },
		(update, changed) => {
			applied.push(update);
			changes.push(changed);
		},
		async () => {
			settled.count++;
		},
		() => scale,
	);
	return { quality, applied, changes, settled, setScale: (to: number) => (scale = to) };
}

/**
 * Runs `test` while the table counts `name` as fixed while a preset runs, as the settings of
 * pipelines and render targets are.
 */
async function asStartSetting(name: QualitySettingName, test: () => Promise<void>): Promise<void> {
	const live = LIVE_SETTINGS as QualitySettingName[];
	const at = live.indexOf(name);
	live.splice(at, 1);
	try {
		await test();
	} finally {
		live.splice(at, 0, name);
	}
}

describe('SketchQuality', () => {
	it('starts with the preset and the settings that the page chose', () => {
		const { quality, applied } = medium();
		expect(quality.preset).toBe('medium');
		expect(quality.settings).toEqual(MEDIUM);
		expect(quality.settings).not.toBe(MEDIUM);
		expect(quality.takeChange()).toBe(NO_CHANGE);
		expect(quality.takeRestart()).toBe(false);
		expect(applied).toEqual([]);
	});

	it('changes a setting, applies the new settings, and notes one change for the next frame', async () => {
		const { quality, applied, changes, settled } = medium();
		await quality.set({ maxPixelRatio: 1.25 });
		expect(quality.settings.maxPixelRatio).toBe(1.25);
		expect(applied).toEqual([{ preset: 'medium', settings: { ...MEDIUM, maxPixelRatio: 1.25 } }]);
		expect(changes).toEqual([['maxPixelRatio']]);
		expect(quality.takeChange()).toBe(LIVE_CHANGE);
		expect(quality.takeChange()).toBe(NO_CHANGE);
		// A live change waits for no frame.
		expect(quality.takeRestart()).toBe(false);
		expect(settled.count).toBe(0);
	});

	it('names only the settings that took new values', () => {
		const { quality, changes } = medium();
		quality.set({
			maxPixelRatio: MEDIUM.maxPixelRatio,
			maxAnisotropy: 2,
			uploadBytesPerFrame: 1_048_576,
		});
		expect(changes).toEqual([['maxAnisotropy', 'uploadBytesPerFrame']]);
		expect(quality.settings).toEqual({
			...MEDIUM,
			maxAnisotropy: 2,
			uploadBytesPerFrame: 1_048_576,
		});
	});

	it('applies a copy, which later changes leave alone', () => {
		const { quality, applied } = medium();
		quality.set({ maxPixelRatio: 1 });
		quality.set({ maxPixelRatio: Number.POSITIVE_INFINITY });
		expect(applied.map((update) => update.settings.maxPixelRatio)).toEqual([
			1,
			Number.POSITIVE_INFINITY,
		]);
	});

	it('notes no change when a setting keeps its value', () => {
		const { quality, applied } = medium();
		quality.set({ maxPixelRatio: 2 });
		quality.set({});
		quality.set({ maxPixelRatio: undefined });
		expect(applied).toEqual([]);
		expect(quality.takeChange()).toBe(NO_CHANGE);
	});

	it('refuses a setting or a value that it does not take with E1213, and changes nothing', () => {
		const { quality, applied } = medium();
		expect(() => quality.set({ maxPixelRatio: 0 })).toThrow('E1213');
		expect(() => quality.set({ maxAnisotropy: 32 })).toThrow('E1213');
		expect(() => quality.set({ maxPixelRatio: 1, uploadBytesPerFrame: 1024 })).toThrow('E1213');
		// The anti-aliasing mode is fixed when the engine starts, and the memory maximum before it loads.
		expect(() => quality.set({ minRenderScale: 0.2 })).toThrow('E1213');
		expect(() => quality.set({ maxRenderScale: 1.5 })).toThrow('E1213');
		expect(() => quality.set({ antialias: 'fxaa' })).toThrow('fixed when the engine starts');
		expect(() => quality.set({ memoryMaximumMiB: 512 } as Partial<QualitySettings>)).toThrow(
			'E1213',
		);
		expect(quality.settings).toEqual(MEDIUM);
		expect(applied).toEqual([]);
		expect(quality.takeChange()).toBe(NO_CHANGE);
	});

	it('restarts the preset when a setting fixed while a preset runs changes', async () => {
		const { quality, changes, settled } = medium();
		quality.set({ maxAnisotropy: 2 });
		quality.takeChange();
		// The same preset gives the setting back its value, which counts as a start-time change.
		await asStartSetting('maxAnisotropy', () => quality.setPreset('medium'));
		expect(quality.settings.maxAnisotropy).toBe(MEDIUM.maxAnisotropy);
		expect(changes.at(-1)).toEqual(['maxAnisotropy']);
		expect(settled.count).toBe(1);
		expect(quality.takeRestart()).toBe(true);
		expect(quality.takeChange()).toBe(RESTART_CHANGE);
	});

	it("tells the page of the check's rounds so far with the check's lower preset", async () => {
		const { quality, applied } = medium();
		const soFar = {
			from: 'medium',
			targetFps: 60,
			rounds: [{ preset: 'medium', presentedFps: 40, completedFps: 40 }],
			reused: false,
		} as const;
		await quality.lower({ ...soFar, rounds: [...soFar.rounds] });
		expect(applied.at(-1)?.preset).toBe('low');
		expect(applied.at(-1)?.check).toEqual({ ...soFar, rounds: [...soFar.rounds] });
		// The lowering does not end the check.
		expect(applied.at(-1)?.checked).toBeUndefined();
	});

	it("keeps the lower preset's anti-aliasing mode when a later setPreset changes the preset", async () => {
		const { quality } = medium();
		await quality.lower();
		expect(quality.settings.antialias).toBe('fxaa');
		// A device cannot take a heavier mode than the one it draws with, so the setting stays on
		// the mode that the canvas draws, whatever preset comes next.
		await quality.setPreset('high');
		expect(quality.preset).toBe('high');
		expect(quality.settings.antialias).toBe('fxaa');
	});

	it("keeps the settings fixed when the engine starts through setPreset, and the check takes the lower preset's anti-aliasing", async () => {
		const { quality } = medium();
		await quality.setPreset('ultra');
		expect(quality.settings.antialias).toBe(MEDIUM.antialias);
		await quality.lower();
		await quality.lower();
		await quality.lower();
		expect(quality.preset).toBe('low');
		// A device can move to a lighter mode while it runs, so the check's lower preset gives it.
		expect(quality.settings.antialias).toBe('fxaa');
	});

	it("raises the lowest tier's cap of the render scale to a floor that the sketch sets itself", async () => {
		const tier = lowestTierSettings('webgpu');
		const inTier = {
			steps: 0,
			farCascadeInterval: MEDIUM.farCascadeInterval,
			shadowFilter: MEDIUM.shadowFilter,
			bloomSize: MEDIUM.bloomSize,
			aoScale: MEDIUM.aoScale,
			ssrScale: MEDIUM.ssrScale,
			contactShadowSteps: MEDIUM.contactShadowSteps,
			farAnimationInterval: MEDIUM.farAnimationInterval,
			lowest: true,
		};
		const start = {
			preset: 'medium',
			settings: { ...MEDIUM, ...tier },
			options: tier,
			highest: 'ultra',
		} as const;
		const quality = new SketchQuality(start, () => {}, undefined, undefined, inTier);
		expect(quality.settings.maxRenderScale).toBe(LOWEST_TIER_SCALE);
		await quality.set({ minRenderScale: 1 });
		expect([quality.settings.minRenderScale, quality.settings.maxRenderScale]).toEqual([1, 1]);
		expect(quality.owns('minRenderScale')).toBe(true);
		expect(quality.owns('maxRenderScale')).toBe(false);
		// A cap that the sketch set itself is its own choice, which a floor above it contradicts.
		const capped = new SketchQuality(start, () => {}, undefined, undefined, inTier);
		await capped.set({ maxRenderScale: 0.5 });
		expect(() => capped.set({ minRenderScale: 1 })).toThrow('E1213');
		// Outside the tier, a floor above the cap is still the sketch's mistake.
		const { quality: outside } = medium();
		await outside.set({ maxRenderScale: 0.7 });
		expect(() => outside.set({ minRenderScale: 0.9 })).toThrow('E1213');
	});

	it('keeps the lowest render scale at or below the highest', async () => {
		const { quality, applied } = medium();
		expect(() => quality.set({ maxRenderScale: 0.5 })).toThrow(
			'quality.set() would give minRenderScale 0.6, above maxRenderScale 0.5.',
		);
		expect(() => quality.set({ minRenderScale: 0.9, maxRenderScale: 0.8 })).toThrow('E1213');
		expect(applied).toEqual([]);
		await quality.set({ minRenderScale: 0.5, maxRenderScale: 0.5 });
		expect(quality.settings).toEqual({ ...MEDIUM, minRenderScale: 0.5, maxRenderScale: 0.5 });
	});

	it('reads the render scale that the engine draws at', () => {
		const { quality, setScale } = medium();
		expect(quality.renderScale).toBe(0.8);
		setScale(0.65);
		expect(quality.renderScale).toBe(0.65);
	});

	it('keeps the change handlers until their remover runs', () => {
		const { quality } = medium();
		const handler = () => {};
		const remove = quality.onChange(handler);
		expect([...quality.handlers]).toEqual([handler]);
		remove();
		expect(quality.handlers.size).toBe(0);
	});
});

describe('SketchQuality.lower', () => {
	it('moves to the next lighter preset, and waits for its frame, as setPreset does', async () => {
		const { quality, applied, settled } = medium();
		await quality.lower();
		expect(quality.preset).toBe('low');
		// The device moves to the lower preset's anti-aliasing mode, which costs less to draw.
		expect(quality.settings).toEqual(fromMedium('low', { antialias: 'fxaa' }));
		expect(applied.at(-1)?.preset).toBe('low');
		expect(settled.count).toBe(1);
		expect(quality.takeRestart()).toBe(true);
	});

	it('treats a restoration as a preset switch without a choice, so a trial can go back', async () => {
		const { quality, applied, settled } = medium({
			preset: 'high',
			settings: presetSettings('high'),
		});
		await quality.lower(undefined, 'medium');
		expect(quality.preset).toBe('medium');
		await quality.restore(undefined, 'high');
		expect(quality.preset).toBe('high');
		expect(quality.settings).toEqual(presetSettings('high'));
		expect(applied.at(-1)?.choice).toBeUndefined();
		expect(settled.count).toBe(2);
	});

	it('keeps the settings that the sketch chose itself and those of the page', async () => {
		const { quality, changes } = medium({
			options: { maxPixelRatio: 1 },
			settings: { ...MEDIUM, maxPixelRatio: 1 },
		});
		quality.set({ maxAnisotropy: 16 });
		quality.own('uploadBytesPerFrame');
		await quality.lower();
		expect(quality.preset).toBe('low');
		const low = presetSettings('low');
		expect(quality.settings).toEqual({
			maxPixelRatio: 1,
			minRenderScale: low.minRenderScale,
			maxRenderScale: low.maxRenderScale,
			shadowFilter: low.shadowFilter,
			farCascadeInterval: low.farCascadeInterval,
			followMovingCasters: low.followMovingCasters,
			farAnimationInterval: low.farAnimationInterval,
			shadowCascadeBlend: low.shadowCascadeBlend,
			castShadows: low.castShadows,
			bloomSize: low.bloomSize,
			bloom: low.bloom,
			aoScale: low.aoScale,
			contactShadowSteps: low.contactShadowSteps,
			dofSamples: low.dofSamples,
			subsurfaceSamples: low.subsurfaceSamples,
			ssrScale: low.ssrScale,
			ssrSteps: low.ssrSteps,
			bounceRays: low.bounceRays,
			exposureMeter: low.exposureMeter,
			fogSlices: low.fogSlices,
			reflectionScale: low.reflectionScale,
			probeSize: low.probeSize,
			areaLights: low.areaLights,
			lightFit: low.lightFit,
			softParticles: low.softParticles,
			lodThreshold: low.lodThreshold,
			lodShadowThreshold: low.lodShadowThreshold,
			cardThinning: low.cardThinning,
			lodFade: low.lodFade,
			physicalSky: low.physicalSky,
			cloudSteps: low.cloudSteps,
			softwareOcclusion: low.softwareOcclusion,
			parallax: low.parallax,
			governor: low.governor,
			governorLevels: low.governorLevels,
			maxAnisotropy: 16,
			textureMemoryMiB: low.textureMemoryMiB,
			uploadBytesPerFrame: MEDIUM.uploadBytesPerFrame,
			antialias: low.antialias,
			momentTransparency: MEDIUM.momentTransparency,
			shadowCascades: MEDIUM.shadowCascades,
			shadowMapSize: MEDIUM.shadowMapSize,
			shadowTiles: MEDIUM.shadowTiles,
			shadowTileSize: MEDIUM.shadowTileSize,
			heroTileSize: MEDIUM.heroTileSize,
			pointLightShadows: MEDIUM.pointLightShadows,
			depthPrepass: MEDIUM.depthPrepass,
			gpuOcclusion: MEDIUM.gpuOcclusion,
			morphTargets: MEDIUM.morphTargets,
		});
		// The preset changed, and of the settings only the lowest render scale, the texture memory
		// budget, the shadow filter, the far cascades' interval, bloom's size, depth of field's taps,
		// the reflections' size, the probes' size, the cap of area lights, soft particles, the levels
		// of detail, parallax and the fitted light clusters did.
		expect(changes.at(-1)).toEqual([
			'minRenderScale',
			'textureMemoryMiB',
			'shadowFilter',
			'farCascadeInterval',
			'bloomSize',
			'dofSamples',
			'ssrScale',
			'ssrSteps',
			'exposureMeter',
			'fogSlices',
			'reflectionScale',
			'probeSize',
			'areaLights',
			'softParticles',
			'lodThreshold',
			'lodFade',
			'physicalSky',
			'parallax',
			'antialias',
			'lightFit',
		]);
	});
});

describe('the texture memory cap of phones and tablets', () => {
	it("caps each preset's texture memory, but not the page's own value", async () => {
		const capped = medium({ textureCapMiB: 1008 });
		await capped.quality.setPreset('ultra');
		expect(capped.quality.settings.textureMemoryMiB).toBe(1008);
		await capped.quality.setPreset('low');
		expect(capped.quality.settings.textureMemoryMiB).toBe(256);
		await capped.quality.lower();
		expect(capped.quality.settings.textureMemoryMiB).toBe(256);
		const own = medium({ textureCapMiB: 1008, options: { textureMemoryMiB: 1500 } });
		await own.quality.setPreset('ultra');
		expect(own.quality.settings.textureMemoryMiB).toBe(1500);
	});
});

describe('SketchQuality.setPreset', () => {
	it("gives every setting the new preset's value, and waits for the new preset's frame", async () => {
		const { quality, applied, changes, settled } = medium();
		quality.set({ maxPixelRatio: 1 });
		quality.takeChange();
		await quality.setPreset('low');
		expect(quality.preset).toBe('low');
		expect(quality.settings).toEqual(fromMedium('low'));
		expect(Object.keys(quality.settings)).toEqual([...SKETCH_SETTINGS]);
		expect(applied.at(-1)).toEqual({ preset: 'low', settings: fromMedium('low'), choice: 'low' });
		// Low and Medium share the highest render scale, following of moving casters, the far
		// characters' update interval, cascade blend, software occlusion culling, governor and the
		// shadow maps' level threshold, and on WebGPU the ambient occlusion scale, contact shadow
		// steps and subsurface blur too. Both draw no bounce light.
		const same = [
			'maxRenderScale',
			'followMovingCasters',
			'farAnimationInterval',
			'shadowCascadeBlend',
			'castShadows',
			'bloom',
			'aoScale',
			'contactShadowSteps',
			'subsurfaceSamples',
			'bounceRays',
			'cloudSteps',
			'softwareOcclusion',
			'governor',
			'governorLevels',
			'lodShadowThreshold',
			'cardThinning',
			'depthPrepass',
		];
		expect(changes.at(-1)).toEqual(LIVE_SETTINGS.filter((name) => !same.includes(name)));
		expect(settled.count).toBe(1);
		// The next frame holds for its pipelines, and its handlers hear of a new preset.
		expect(quality.takeRestart()).toBe(true);
		expect(quality.takeRestart()).toBe(false);
		expect(quality.takeChange()).toBe(RESTART_CHANGE);
	});

	it("keeps the settings that the page's options give", async () => {
		const { quality } = medium({
			options: { maxPixelRatio: 1 },
			settings: { ...MEDIUM, maxPixelRatio: 1 },
		});
		await quality.setPreset('ultra');
		expect(quality.settings).toEqual(fromMedium('ultra', { maxPixelRatio: 1 }));
	});

	it("caps the preset at the GPU path's highest", async () => {
		const { quality } = medium({ highest: 'medium' });
		await quality.setPreset('ultra');
		expect(quality.preset).toBe('medium');
		await quality.setPreset('low');
		expect(quality.preset).toBe('low');
	});

	it('keeps a pick of the preset that already runs as the visitor choice, without a new frame', async () => {
		const { quality, applied, settled } = medium({ highest: 'medium' });
		await quality.setPreset('high');
		// High caps to Medium, which already runs: no setting changes, but the pick is kept.
		expect(applied).toEqual([{ preset: 'medium', settings: MEDIUM, choice: 'medium' }]);
		expect(settled.count).toBe(0);
		expect(quality.takeRestart()).toBe(false);
		expect(quality.takeChange()).toBe(NO_CHANGE);
	});

	it("gives live settings back the running preset's values without waiting", async () => {
		const { quality, changes, settled } = medium();
		quality.set({ maxPixelRatio: 1 });
		await quality.setPreset('medium');
		expect(quality.settings).toEqual(MEDIUM);
		expect(changes.at(-1)).toEqual(['maxPixelRatio']);
		expect(settled.count).toBe(0);
		expect(quality.takeRestart()).toBe(false);
	});

	it('refuses a name that is no preset with E1213, and changes nothing', () => {
		const { quality, applied } = medium();
		for (const bad of ['auto', 'Low', 'epic', 2])
			expect(() => quality.setPreset(bad as QualityPreset)).toThrow('E1213');
		expect(() => quality.setPreset('epic' as QualityPreset)).toThrow(
			"quality.setPreset() got the preset \"epic\", which is not 'low', 'medium', 'high' or 'ultra'.",
		);
		expect(quality.preset).toBe('medium');
		expect(applied).toEqual([]);
	});

	it("puts back the preset's values of the settings that set changed", async () => {
		const { quality } = medium();
		quality.set({ maxAnisotropy: 16 });
		await quality.setPreset('low');
		expect(quality.settings).toEqual(fromMedium('low'));
		// The sketch's choice ended with the preset change, so the check's lower preset applies.
		await quality.lower();
		expect(quality.settings.maxAnisotropy).toBe(presetSettings('low').maxAnisotropy);
	});

	it("ends each of the check's steps on the settings that a start with its stored result takes", async () => {
		for (const options of [{}, { antialias: 'none' as const, maxPixelRatio: 1 }]) {
			const quality = new SketchQuality(
				{ preset: 'ultra', settings: presetSettings('ultra', options), options, highest: 'ultra' },
				() => {},
			);
			for (const to of ['high', 'medium', 'low'] as const) {
				await quality.lower();
				expect(quality.settings).toEqual(checkedSettings('ultra', to, options));
			}
		}
	});

	it('gives the page the preset check with the preset it chose, and changes no setting', () => {
		const { quality, applied, changes } = medium();
		const check = {
			from: 'high' as const,
			targetFps: 60,
			rounds: [{ preset: 'medium' as const, presentedFps: 60, completedFps: 60 }],
			reused: false,
		};
		quality.report(check);
		expect(applied).toEqual([{ preset: 'medium', settings: MEDIUM, check, checked: true }]);
		expect(changes).toEqual([[]]);
	});

	it('tells the page that a check ended without a result, and counts the presets that the sketch asks for', async () => {
		const { quality, applied } = medium();
		await quality.setPreset('low');
		expect(quality.presetRequests).toBe(1);
		quality.report(undefined);
		expect(applied.at(-1)).toEqual({ preset: 'low', settings: quality.settings, checked: true });
	});
});

describe('SketchQuality.setBudget', () => {
	it('registers a budget at the full scale, and calls its onScale at once', () => {
		const { quality } = medium();
		const scales: number[] = [];
		const ai = quality.setBudget({ name: 'ai', ms: 2, onScale: (scale) => scales.push(scale) });
		expect([ai.name, ai.scale, ai.ms]).toEqual(['ai', 1, 2]);
		expect(scales).toEqual([1]);
		expect(quality.budgets.steps).toBe(4);
		expect(quality.takeChange()).toBe(NO_CHANGE);
	});

	it("follows the governor's steps down to each budget's floor, and calls onScale on each change", () => {
		const { quality } = medium();
		const scales: number[] = [];
		const ai = quality.setBudget({ name: 'ai', ms: 2, onScale: (scale) => scales.push(scale) });
		const sparks = quality.setBudget({ name: 'sparks', ms: 1, min: 0.5 });
		const report = () => {
			throw new Error('no handler throws');
		};
		for (const level of [1, 2, 3, 4, 2, 0]) quality.budgets.follow(level, report);
		expect(scales).toEqual([1, 0.75, 0.5, 0.25, 0, 0.5, 1]);
		expect([ai.scale, sparks.scale]).toEqual([1, 1]);
		quality.budgets.follow(3, report);
		expect([ai.scale, ai.ms, sparks.scale, sparks.ms]).toEqual([0.25, 0.5, 0.5, 0.5]);
	});

	it('allows the steps down to the lowest floor, and counts each change of them', () => {
		const { quality } = medium();
		const { budgets } = quality;
		const sparks = quality.setBudget({ name: 'sparks', ms: 1, min: 0.5 });
		expect([budgets.steps, budgets.changes]).toEqual([2, 1]);
		const ai = quality.setBudget({ name: 'ai', ms: 2, min: 0.3 });
		expect([budgets.steps, budgets.changes]).toEqual([3, 2]);
		// A budget whose floor allows no more steps leaves the count alone.
		quality.setBudget({ name: 'fog', ms: 1, min: 0.75 });
		expect([budgets.steps, budgets.changes]).toEqual([3, 2]);
		ai.remove();
		expect([budgets.steps, budgets.changes]).toEqual([2, 3]);
		ai.remove();
		sparks.remove();
		expect(budgets.steps).toBe(1);
	});

	it('replaces a budget of the same name, and starts it at the scale of the steps taken', () => {
		const { quality } = medium();
		const first = quality.setBudget({ name: 'ai', ms: 2 });
		quality.budgets.follow(2, () => {});
		const scales: number[] = [];
		const second = quality.setBudget({
			name: 'ai',
			ms: 4,
			min: 0.75,
			onScale: (scale) => scales.push(scale),
		});
		expect(second).toBe(first);
		expect([second.scale, second.ms]).toEqual([0.75, 3]);
		expect(scales).toEqual([0.75]);
		expect(quality.budgets.steps).toBe(1);
	});

	it('stops calling onScale after remove, and keeps the last scale', () => {
		const { quality } = medium();
		const scales: number[] = [];
		const ai = quality.setBudget({ name: 'ai', ms: 2, onScale: (scale) => scales.push(scale) });
		quality.budgets.follow(1, () => {});
		ai.remove();
		quality.budgets.follow(0, () => {});
		expect(scales).toEqual([1, 0.75]);
		expect(ai.scale).toBe(0.75);
		expect(quality.budgets.steps).toBe(0);
	});

	it('reports an error that onScale throws, and moves the other budgets on', () => {
		const { quality } = medium();
		const errors: unknown[] = [];
		const failing = new Error('the handler failed');
		let calls = 0;
		quality.setBudget({
			name: 'ai',
			ms: 2,
			onScale: () => {
				if (calls++ > 0) throw failing;
			},
		});
		const sparks = quality.setBudget({ name: 'sparks', ms: 1 });
		quality.budgets.follow(1, (error) => errors.push(error));
		expect(errors).toEqual([failing]);
		expect(sparks.scale).toBe(0.75);
	});

	it('refuses options that it does not take with E1213, and registers nothing', () => {
		const { quality } = medium();
		const bad = [
			null,
			{ name: '', ms: 2 },
			{ name: 'ai' },
			{ name: 'ai', ms: 0 },
			{ name: 'ai', ms: Number.POSITIVE_INFINITY },
			{ name: 'ai', ms: 2, min: -0.1 },
			{ name: 'ai', ms: 2, min: 1.5 },
			{ name: 'ai', ms: 2, onScale: 'fast' },
		];
		for (const options of bad)
			expect(() => quality.setBudget(options as unknown as QualityBudgetOptions)).toThrow('E1213');
		expect(quality.budgets.steps).toBe(0);
	});
});
