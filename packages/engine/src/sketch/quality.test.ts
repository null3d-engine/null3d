import { beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import type { PresetCheck } from '../quality/check';
import {
	BUILD_AHEAD,
	checkedSettings,
	LIMIT_SETTINGS,
	LIVE_SETTINGS,
	LOWEST_TIER_SCALE,
	lowered,
	lowestTierSettings,
	presetSettings,
	type QualityPreset,
	type QualitySettingName,
	type QualitySettings,
	SKETCH_SETTINGS,
	SMALL_TABLET_MIN_PIXEL_RATIO,
	START_SETTINGS,
} from '../quality/presets';
import {
	LIVE_CHANGE,
	NO_CHANGE,
	type QualityBudgetOptions,
	type QualityStart,
	type QualityUpdate,
	RAISE_LIMITS,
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
		START_SETTINGS.map((name) => [name, MEDIUM[name as keyof QualitySettings]]),
	) as Partial<QualitySettings>;
	return presetSettings(preset, { ...start, ...options });
}

/** The preset check's step of `quality` to the next lighter preset. */
const lower = (quality: SketchQuality, check?: PresetCheck) =>
	quality.step(check, lowered(quality.preset, 1));

/**
 * A sketch's quality API on Medium, with the page's options and GPU path from `start`, the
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
		expect(applied).toEqual([
			{ preset: 'medium', settings: { ...MEDIUM, maxPixelRatio: 1.25, minPixelRatio: 1 } },
		]);
		expect(changes).toEqual([['maxPixelRatio', 'minPixelRatio']]);
		expect(quality.takeChange()).toBe(LIVE_CHANGE);
		expect(quality.takeChange()).toBe(NO_CHANGE);
		// A live change waits for no frame.
		expect(quality.takeRestart()).toBe(false);
		expect(settled.count).toBe(0);
	});

	it('keeps one device pixel per CSS pixel while the sketch caps the ratio, unless it sets a floor', async () => {
		const { quality } = medium();
		const floor = () => quality.settings.minPixelRatio;
		quality.set({ maxPixelRatio: 1 });
		expect(floor()).toBe(1);
		// A higher cap gives the preset's floor back.
		quality.set({ maxPixelRatio: 3 });
		expect(floor()).toBe(0);
		// The sketch's own render scale floor is the one that it wants, in the same call or later.
		quality.set({ maxPixelRatio: 1, minRenderScale: 0.5 });
		expect(floor()).toBe(0);
		await quality.step(undefined, 'low');
		expect(floor()).toBe(0);
		// Its own pixel floor holds beside both, and through a step of the preset check.
		quality.set({ minPixelRatio: 0.8 });
		quality.set({ maxPixelRatio: 1.25 });
		await quality.step(undefined, 'medium');
		expect(floor()).toBe(0.8);
		await quality.setPreset('medium');
		expect(floor()).toBe(0);
	});

	it('keeps a start value that the options leave empty, at the start and after the lowest tier', async () => {
		const settings = { ...presetSettings('low'), gpuOcclusion: false };
		const options = { gpuOcclusion: undefined };
		const { quality } = medium({ preset: 'low', settings, options });
		await quality.setPreset('high');
		expect(quality.settings.gpuOcclusion).toBe(false);
		quality.keepOptions(options);
		await quality.setPreset('ultra');
		expect(quality.settings.gpuOcclusion).toBe(false);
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
		// The anti-aliasing mode changes only with the preset, and the memory maximum before the load.
		expect(() => quality.set({ minRenderScale: 0.2 })).toThrow('E1213');
		expect(() => quality.set({ maxRenderScale: 1.5 })).toThrow('E1213');
		expect(() => quality.set({ antialias: 'fxaa' })).toThrow('changes only with the preset');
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
		await lower(quality, { ...soFar, rounds: [...soFar.rounds] });
		expect(applied.at(-1)?.preset).toBe('low');
		expect(applied.at(-1)?.check).toEqual({ ...soFar, rounds: [...soFar.rounds] });
		// The lowering does not end the check.
		expect(applied.at(-1)?.checked).toBeUndefined();
	});

	it("takes each preset's anti-aliasing mode, whatever preset the engine started at", async () => {
		const { quality } = medium();
		await lower(quality);
		expect(quality.settings.antialias).toBe('fxaa');
		for (const preset of ['high', 'ultra', 'low', 'medium'] as const) {
			await quality.setPreset(preset);
			expect(quality.settings.antialias).toBe(presetSettings(preset).antialias);
		}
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

describe('SketchQuality.step', () => {
	it('moves to the next lighter preset, and waits for its frame, as setPreset does', async () => {
		const { quality, applied, settled } = medium();
		await lower(quality);
		expect(quality.preset).toBe('low');
		expect(quality.settings).toEqual(fromMedium('low'));
		expect(applied.at(-1)?.preset).toBe('low');
		expect(settled.count).toBe(1);
		expect(quality.takeRestart()).toBe(true);
	});

	it('treats a restoration as a preset switch without a choice, so a trial can go back', async () => {
		const { quality, applied, settled } = medium({
			preset: 'high',
			settings: presetSettings('high'),
		});
		await quality.step(undefined, 'medium');
		expect(quality.preset).toBe('medium');
		await quality.step(undefined, 'high');
		expect(quality.preset).toBe('high');
		expect(quality.settings).toEqual(presetSettings('high'));
		expect(applied.at(-1)?.choice).toBeUndefined();
		expect(settled.count).toBe(2);
	});

	it('keeps the settings that the sketch chose itself and those of the page', async () => {
		const { quality, changes } = medium({
			options: { maxPixelRatio: 1 },
			settings: { ...MEDIUM, maxPixelRatio: 1, minPixelRatio: 1 },
		});
		quality.set({ maxAnisotropy: 16 });
		quality.own('uploadBytesPerFrame');
		await lower(quality);
		expect(quality.preset).toBe('low');
		expect(quality.settings).toEqual({
			...presetSettings('low'),
			maxPixelRatio: 1,
			minPixelRatio: 1,
			maxAnisotropy: 16,
			uploadBytesPerFrame: MEDIUM.uploadBytesPerFrame,
			gpuOcclusion: MEDIUM.gpuOcclusion,
		});
		const changed = changes.at(-1);
		expect(changed).toContain('shadowMapSize');
		for (const name of ['maxPixelRatio', 'maxAnisotropy', 'uploadBytesPerFrame'] as const)
			expect(changed).not.toContain(name);
	});
});

describe('the texture memory cap of phones and tablets', () => {
	it("caps each preset's texture memory, and the page's own value too", async () => {
		const capped = medium({ textureCapMiB: 1008 });
		await capped.quality.setPreset('ultra');
		expect(capped.quality.settings.textureMemoryMiB).toBe(1008);
		await capped.quality.setPreset('low');
		expect(capped.quality.settings.textureMemoryMiB).toBe(256);
		await lower(capped.quality);
		expect(capped.quality.settings.textureMemoryMiB).toBe(256);
		const own = medium({ textureCapMiB: 1008, options: { textureMemoryMiB: 1500 } });
		await own.quality.setPreset('ultra');
		expect(own.quality.settings.textureMemoryMiB).toBe(1008);
	});
});

describe('the fixed limits of a preset', () => {
	/** What the console printed as warnings while `run` ran. */
	async function warnings(run: () => Promise<void> | void): Promise<string[]> {
		const printed: string[] = [];
		const warn = spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => {
			printed.push(parts.join(' '));
		});
		try {
			await run();
		} finally {
			warn.mockRestore();
		}
		return printed;
	}

	it('cuts what a sketch asks for past them, with one warning for each setting', async () => {
		const printed = await warnings(() => {
			const { quality } = medium();
			quality.set({ geometryMemoryMiB: 4096 });
			expect(quality.settings.geometryMemoryMiB).toBe(MEDIUM.geometryMemoryMiB);
			quality.set({ geometryMemoryMiB: 8192, shadowMemoryMiB: 500 });
			expect(quality.settings.geometryMemoryMiB).toBe(MEDIUM.geometryMemoryMiB);
			expect(quality.settings.shadowMemoryMiB).toBe(MEDIUM.shadowMemoryMiB);
			quality.set({ geometryMemoryMiB: 20 });
			expect(quality.settings.geometryMemoryMiB).toBe(20);
		});
		expect(printed).toHaveLength(2);
		expect(printed[0]).toContain('quality.set() asked for geometryMemoryMiB 4096');
		expect(printed[0]).toContain(`the limit is ${MEDIUM.geometryMemoryMiB} on the medium preset`);
		expect(printed[0]).toContain("names the 'ultra' preset or raises the limit");
		expect(printed[1]).toContain('shadowMemoryMiB 500');
	});

	it("keeps what the page asked for, for a heavier preset's larger limit", async () => {
		const printed = await warnings(async () => {
			const { quality } = medium({ options: { textureMemoryMiB: 2048 } });
			await quality.setPreset('low');
			expect(quality.settings.textureMemoryMiB).toBe(256);
			await quality.setPreset('high');
			expect(quality.settings.textureMemoryMiB).toBe(1024);
			await quality.setPreset('ultra');
			expect(quality.settings.textureMemoryMiB).toBe(2048);
		});
		expect(printed).toHaveLength(1);
	});

	it('holds them on every path that brings a value', async () => {
		const huge = {
			textureMemoryMiB: 4096,
			geometryMemoryMiB: 9999,
			shadowMemoryMiB: 999,
			maxPixels: Number.POSITIVE_INFINITY,
		};
		/** The four limits of `from`. */
		const limitsOf = (from: QualitySettings) =>
			Object.fromEntries(LIMIT_SETTINGS.map((name) => [name, from[name]]));
		const low = limitsOf(presetSettings('low'));
		await warnings(async () => {
			// The page's start, whatever it hands over.
			const { quality } = medium({
				preset: 'low',
				settings: { ...presetSettings('low'), ...huge },
				options: huge,
				textureCapMiB: 1008,
			});
			expect(limitsOf(quality.settings)).toEqual(low);
			// A change that the governor or the end of the lowest tier makes.
			await quality.setGoverned(huge);
			expect(limitsOf(quality.settings)).toEqual(low);
			// A step of the calibration, there and back.
			quality.set(huge);
			await quality.step(undefined, 'medium');
			expect(limitsOf(quality.settings)).toEqual(limitsOf(MEDIUM));
			await quality.step(undefined, 'low');
			expect(limitsOf(quality.settings)).toEqual(low);
			// Ultra has no limit of its own, but the device keeps its cap on textures.
			await quality.setPreset('ultra');
			quality.set(huge);
			expect(limitsOf(quality.settings)).toEqual({ ...huge, textureMemoryMiB: 1008 });
		});
	});

	for (const name of LIMIT_SETTINGS)
		it(`takes no write to ${name}, and no later change raises it`, async () => {
			const { quality, applied } = medium();
			const settings = quality.settings as QualitySettings;
			const limit = settings[name];
			expect(() => {
				settings[name] = Number.POSITIVE_INFINITY;
			}).toThrow(TypeError);
			expect(() => Object.assign(settings, { [name]: Number.POSITIVE_INFINITY })).toThrow(
				TypeError,
			);
			expect(Object.isFrozen(settings)).toBe(true);
			expect(() => Object.defineProperty(settings, name, { value: 1e9 })).toThrow(TypeError);
			expect(settings[name]).toBe(limit);
			// Every setting goes to the engine with each change, whichever setting the change names.
			await quality.set({ shadowFilter: 1 });
			expect(applied).toHaveLength(1);
			expect(applied[0]?.settings[name]).toBe(limit);
			expect(applied[0]?.settings.shadowFilter).toBe(1);
			// What the engine takes is its own copy, so a write to it changes no later one.
			(applied[0] as QualityUpdate).settings[name] = Number.POSITIVE_INFINITY;
			quality.report(undefined);
			expect(applied[1]?.settings[name]).toBe(limit);
			expect(settings[name]).toBe(limit);
		});

	it('cuts every limit again in a change that names none of them', async () => {
		const { quality, applied } = medium();
		// No way of the API puts such a value here. The last cut holds even where one gets in.
		const kept = (quality as unknown as { values: QualitySettings }).values;
		for (const name of LIMIT_SETTINGS) kept[name] = Number.POSITIVE_INFINITY;
		await quality.set({ shadowFilter: 1 });
		quality.report(undefined);
		expect(applied).toHaveLength(2);
		for (const { settings } of applied)
			for (const name of LIMIT_SETTINGS) expect(settings[name]).toBe(MEDIUM[name]);
	});

	it('takes no write to the preset, which would bring the limits of another', async () => {
		const { quality, applied } = medium();
		expect(() => {
			(quality as { preset: QualityPreset }).preset = 'ultra';
		}).toThrow(TypeError);
		await quality.set({ textureMemoryMiB: Number.POSITIVE_INFINITY });
		await quality.set({ shadowFilter: 1 });
		expect(applied.at(-1)?.preset).toBe('medium');
		for (const name of LIMIT_SETTINGS) expect(applied.at(-1)?.settings[name]).toBe(MEDIUM[name]);
	});

	it('shows each change in the settings that a sketch read before it', async () => {
		const { quality } = medium();
		const { settings } = quality;
		await quality.set({ maxPixels: 100_000 });
		expect(settings.maxPixels).toBe(100_000);
		expect(quality.settings).toBe(settings);
		await quality.setPreset('low');
		expect({ ...settings }).toEqual(fromMedium('low'));
		expect(structuredClone(settings)).toEqual({ ...settings });
	});

	it('takes the raised limits of the page at the start, on every preset whose own is lower', async () => {
		const raised = { geometryMemoryMiB: 400, maxPixels: 30_000_000 };
		const printed = await warnings(async () => {
			const settings = checkedSettings('medium', 'medium', {}, 'webgpu', { raised });
			const { quality } = medium({ raised, settings });
			const now = () => [quality.settings.geometryMemoryMiB, quality.settings.maxPixels];
			expect(now()).toEqual([400, 30_000_000]);
			expect(quality.settings.shadowMemoryMiB).toBe(MEDIUM.shadowMemoryMiB);
			await quality.setPreset('low');
			expect(now()).toEqual([400, 30_000_000]);
			// High's own geometry limit is larger, so it keeps that one.
			await quality.setPreset('high');
			expect(now()).toEqual([512, 30_000_000]);
			await quality.setPreset('ultra');
			expect(now()).toEqual([Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]);
			await quality.step(undefined, 'medium');
			expect(now()).toEqual([400, 30_000_000]);
			// A sketch asks for less as before, and a larger value is cut to the raised limit.
			await quality.set({ geometryMemoryMiB: 100 });
			expect(now()).toEqual([100, 30_000_000]);
			await quality.set({ geometryMemoryMiB: 9999 });
			expect(now()).toEqual([400, 30_000_000]);
		});
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('the limit is 400 on the medium preset');
		expect(printed[0]).toContain('raiseLimits option');
	});

	it('raises the limits during play for a message of the page alone, and takes them back', async () => {
		const { quality, applied, changes } = medium({ options: { shadowMemoryMiB: 60 } });
		await warnings(async () => {
			await quality.set({ textureMemoryMiB: 2000, geometryMemoryMiB: 100 });
			applied.length = 0;
			changes.length = 0;
			quality[RAISE_LIMITS]({
				textureMemoryMiB: 1536,
				geometryMemoryMiB: 900,
				shadowMemoryMiB: 200,
				maxPixels: 9e6,
			});
		});
		expect(applied).toHaveLength(1);
		// The sketch asked for 2,000 MiB of textures and 100 of meshes, and the page's option for 60 of
		// shadow maps.
		const { settings } = applied[0] as QualityUpdate;
		expect(settings.textureMemoryMiB).toBe(1536);
		expect(settings.shadowMemoryMiB).toBe(60);
		expect(settings.maxPixels).toBe(9e6);
		expect(settings.geometryMemoryMiB).toBe(100);
		expect(quality.takeRestart()).toBe(false);
		expect(quality.takeChange()).toBe(LIVE_CHANGE);
		// The next raise replaces the whole of this one.
		quality[RAISE_LIMITS]({ textureMemoryMiB: 1200 });
		expect(quality.settings).toMatchObject({
			textureMemoryMiB: 1200,
			geometryMemoryMiB: 100,
			maxPixels: MEDIUM.maxPixels,
		});
		quality[RAISE_LIMITS](undefined);
		expect(quality.settings.textureMemoryMiB).toBe(MEDIUM.textureMemoryMiB);
		// Nothing changes, so nothing is sent.
		const sent = applied.length;
		quality[RAISE_LIMITS](undefined);
		expect(applied).toHaveLength(sent);
	});

	it('keeps the texture memory of phones and tablets, and raises their other three limits', () => {
		const { quality } = medium({ textureCapMiB: 1008 });
		quality[RAISE_LIMITS]({
			textureMemoryMiB: 1536,
			geometryMemoryMiB: 900,
			shadowMemoryMiB: 200,
			maxPixels: 9e6,
		});
		expect(quality.settings).toMatchObject({
			textureMemoryMiB: 1008,
			geometryMemoryMiB: 900,
			shadowMemoryMiB: 200,
			maxPixels: 9e6,
		});
	});

	it('offers a sketch no name that raises a limit', () => {
		const { quality } = medium();
		const names = new Set<string>();
		for (
			let at: object | null = quality;
			at && at !== Object.prototype;
			at = Object.getPrototypeOf(at)
		)
			for (const name of Object.getOwnPropertyNames(at)) names.add(name);
		expect([...names].filter((name) => /raise/i.test(name))).toEqual([]);
		expect(() =>
			quality.set({ raiseLimits: { maxPixels: 9e6 } } as Partial<QualitySettings>),
		).toThrow('E1213');
	});

	it('leaves Ultra without a limit', async () => {
		const printed = await warnings(async () => {
			const { quality } = medium();
			await quality.setPreset('ultra');
			expect(quality.settings.textureMemoryMiB).toBe(Number.POSITIVE_INFINITY);
			quality.set({ textureMemoryMiB: 100_000, maxPixels: 100_000_000 });
			expect(quality.settings.textureMemoryMiB).toBe(100_000);
			expect(quality.settings.maxPixels).toBe(100_000_000);
		});
		expect(printed).toEqual([]);
	});
});

describe('Low on a tablet with little memory', () => {
	it('keeps its smaller canvas through the changes that a sketch makes', async () => {
		const { quality } = medium({ smallTablet: true });
		expect(quality.settings.maxPixelRatio).toBe(MEDIUM.maxPixelRatio);
		await quality.setPreset('low');
		expect(quality.settings).toMatchObject({
			maxPixelRatio: 1,
			minPixelRatio: SMALL_TABLET_MIN_PIXEL_RATIO,
		});
		await quality.set({ bloom: false });
		expect(quality.settings).toMatchObject({
			maxPixelRatio: 1,
			minPixelRatio: SMALL_TABLET_MIN_PIXEL_RATIO,
		});
		await quality.setPreset('medium');
		expect(quality.settings).toMatchObject({
			maxPixelRatio: MEDIUM.maxPixelRatio,
			minPixelRatio: MEDIUM.minPixelRatio,
		});
	});
});

describe('SketchQuality.setPreset', () => {
	it("gives every setting the new preset's value, and waits for the new preset's frame", async () => {
		const { quality, applied, changes, settled } = medium();
		quality.set({ maxAnisotropy: 1 });
		quality.takeChange();
		await quality.setPreset('low');
		expect(quality.preset).toBe('low');
		expect(quality.settings).toEqual(fromMedium('low'));
		expect(Object.keys(quality.settings)).toEqual([...SKETCH_SETTINGS]);
		expect(applied.at(-1)).toEqual({ preset: 'low', settings: fromMedium('low'), choice: 'low' });
		// Each setting changes whose value on Low differs from Medium's, and no other.
		const low = fromMedium('low');
		const differs = (name: QualitySettingName) =>
			low[name as keyof QualitySettings] !== MEDIUM[name as keyof QualitySettings];
		expect(changes.at(-1)).toEqual(SKETCH_SETTINGS.filter(differs));
		expect(settled.count).toBe(1);
		// The next frame holds for its pipelines, and its handlers hear of a new preset.
		expect(quality.takeRestart()).toBe(true);
		expect(quality.takeRestart()).toBe(false);
		expect(quality.takeChange()).toBe(RESTART_CHANGE);
	});

	it("keeps the settings that the page's options give", async () => {
		const { quality } = medium({
			options: { maxPixelRatio: 1 },
			settings: { ...MEDIUM, maxPixelRatio: 1, minPixelRatio: 1 },
		});
		await quality.setPreset('ultra');
		expect(quality.settings).toEqual(fromMedium('ultra', { maxPixelRatio: 1 }));
	});

	it("runs every preset that the sketch names on WebGPU and WebGL2, with that path's values", async () => {
		for (const tier of ['webgpu', 'webgl2'] as const)
			for (const preset of ['high', 'ultra'] as const) {
				const { quality } = medium({ tier });
				await quality.setPreset(preset);
				expect([tier, quality.preset, quality.choice]).toEqual([tier, preset, preset]);
				// Occlusion culling is fixed at the start, so every preset keeps the start's value.
				expect(quality.settings).toEqual(
					presetSettings(preset, { gpuOcclusion: MEDIUM.gpuOcclusion }, tier),
				);
			}
	});

	it("caps the preset at the GPU path's highest", async () => {
		const { quality } = medium({ tier: 'webgpu-compat', highest: 'medium' });
		await quality.setPreset('ultra');
		expect([quality.preset, quality.choice]).toEqual(['medium', 'medium']);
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
		expect(changes.at(-1)).toEqual(['maxPixelRatio', 'minPixelRatio']);
		expect(settled.count).toBe(0);
		expect(quality.takeRestart()).toBe(false);
	});

	it("goes back to the engine's own choice with 'auto', and names who chose the preset", async () => {
		const { quality, applied } = medium({ automatic: 'high', choice: 'medium' });
		expect(quality.choice).toBe('medium');
		await quality.setPreset('low');
		expect(quality.choice).toBe('low');
		await quality.setPreset('auto');
		expect([quality.choice, quality.preset]).toEqual(['auto', 'high']);
		expect(applied.at(-1)).toMatchObject({ preset: 'high', choice: 'auto' });
		// The preset that a check or a calibration ended at is the engine's choice from then on.
		await quality.step(undefined, 'medium');
		quality.report({
			from: 'high',
			targetFps: 60,
			rounds: [{ preset: 'medium', presentedFps: 60, completedFps: 60 }],
			reused: false,
			endedAt: 'medium',
		});
		await quality.setPreset('low');
		await quality.setPreset('auto');
		expect(quality.preset).toBe('medium');
	});

	it('refuses a name that is no preset with E1213, and changes nothing', () => {
		const { quality, applied } = medium();
		for (const bad of ['Auto', 'Low', 'epic', 2])
			expect(() => quality.setPreset(bad as QualityPreset)).toThrow('E1213');
		expect(() => quality.setPreset('epic' as QualityPreset)).toThrow(
			"quality.setPreset() got the preset \"epic\", which is not 'auto', 'low', 'medium', 'high' or 'ultra'.",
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
		await lower(quality);
		expect(quality.settings.maxAnisotropy).toBe(presetSettings('low').maxAnisotropy);
	});

	it("ends each of the check's steps on the settings that a start with its stored result takes", async () => {
		for (const options of [{}, { antialias: 'none' as const, maxPixelRatio: 1 }]) {
			const quality = new SketchQuality(
				{ preset: 'ultra', settings: presetSettings('ultra', options), options, highest: 'ultra' },
				() => {},
			);
			for (const to of ['high', 'medium', 'low'] as const) {
				await lower(quality);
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

describe('the key of the presets built ahead', () => {
	it('is the same in a second copy of the module, as a built page holds beside its sketch worker', async () => {
		const copy = (await import(`../quality/presets.ts?copy=${Date.now()}`)) as {
			BUILD_AHEAD: symbol;
		};
		expect(copy.BUILD_AHEAD).toBe(BUILD_AHEAD);
		// A quality object of one copy carries its hosts under the key that the other copy reads.
		const { quality } = medium();
		expect((quality as unknown as Record<symbol, unknown>)[copy.BUILD_AHEAD]).toBe(
			quality[BUILD_AHEAD],
		);
	});
});
