// The quality presets in the browser. The ?preset= switch fixes the preset on each GPU path, and
// the engine and the sketch report the same one. Compatibility mode caps the preset at Medium, and the engine
// chooses from the device. Where the engine chooses, the game's first run on a device calibrates
// the preset: up from the device's preset while each holds, and down from it while it misses. Each
// preset's texture settings reach the core. Starts that crash the tab make the next start lighter.
// The crash note stays out of storage that the browser refuses, and leaves after the first seconds
// of play. A later start takes the stored result of the calibration. The stalls of the builds
// ahead are stored while the calibration runs, and stop a later start's builds ahead. A sketch
// changes its settings, its own upload budget stays until the setting changes, and a setting that
// the engine does not take is refused. A sketch changes the preset, and no frame draws without the
// pipelines of the new preset.
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { recordedWords } from '../../packages/cli/src/shader-words.js';
import {
	PERMUTATION_LOD_FADE,
	PERMUTATION_UPSCALE,
} from '../../packages/engine/src/generated/gpu.ts';
import { CALIBRATION_LIMIT_MS, type PresetCheck } from '../../packages/engine/src/quality/check.ts';
import {
	checkedSettings,
	lowered,
	presetSettings,
	QUALITY_PRESETS,
	type QualityPreset,
	type QualitySettings,
} from '../../packages/engine/src/quality/presets.ts';
import type { Tier } from '../../packages/engine/src/shared/tier.ts';
import { roomCostMs, roomLineMs } from '../lib/build-ahead-checks.ts';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult, pageResultWhileProgressing } from '../lib/page-result.ts';
import {
	HEAVY_SPHERES,
	HEAVY_SPHERES_SOFTWARE,
	heavyCheckProblems,
	PRESET_CHANGE,
	type PresetChangeResult,
	presetChangeProblems,
	presetChangeSwitches,
} from '../lib/preset-checks.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

// Each test opens its own page or context, so the file runs in parallel and its tests can spread over shards.
test.describe.configure({ mode: 'parallel' });

/** The texture settings that the core holds. */
interface CoreSettings {
	uploadBudget: number;
	maxAnisotropy: number;
}

/** What the sketch reports: its settings, with JSON's null for Infinity, and the core's. */
interface SketchReport {
	settings: Omit<QualitySettings, 'maxPixelRatio'> & { maxPixelRatio: number | null };
	core: CoreSettings;
}

interface QualityResult {
	ok: boolean;
	error?: string;
	mode: {
		preset: QualityPreset;
		presetCheck: PresetCheck | null;
		calibrates: boolean;
		crashedStarts: number;
		memoryMaximumMiB: number | null;
		keepTextureCopies: boolean;
	};
	/** What the page reads in `engine.quality` as the page ends. */
	quality: {
		preset: QualityPreset;
		antialias: QualitySettings['antialias'];
		antialiasSettled: boolean;
		pixelRatio: number;
		renderScale: number;
		lowestTier: boolean;
	};
	/** What the calibration had measured when createEngine resolved. */
	presetCheckAtStart: PresetCheck | null;
	tier: Tier;
	/** False on WebGL2 without parallel compiles, where no build ahead runs. */
	backgroundCompiles: boolean;
	/** Whether the calibration's builds ahead ran; null where the page reads no control block. */
	builtAhead: boolean | null;
	hints: { coarsePointer: boolean; screenMinEdge: number; deviceMemoryGB: number | null };
	transientAttachments: boolean;
	/** The sketch's preset and settings during its setup. */
	sketch: SketchReport & { preset: string };
	/** The same once the calibration has ended. */
	played: SketchReport & { preset: string };
	changed?: SketchReport;
	refused?: string;
	/** What the sketch reported after it changed the preset. */
	picked?: SketchReport & { preset: QualityPreset; choice: string };
	/** With ?glass, the mode that the frames drew with before a box that lets light through, and after. */
	glass?: { before: string; after: string };
	/** The reports of a first run's calibration. */
	calibration: { done: number; total: number; preset?: QualityPreset }[];
	/** How many of them came before the sketch asked for the calibration. */
	calibrationAtStart: number;
	/** What the sketch reported when the calibration that it asked for ended. */
	calibrated?: SketchReport & { preset: QualityPreset; choice: string; measured: boolean };
	/** For work that the setup named: the reports until it ended and until the scene settled. */
	grown?: { reportsBefore: number; reports: number; checkAtSettled: PresetCheck | null };
	/**
	 * With ?stall=: the stalls of the builds ahead in the control block when createEngine
	 * resolved, whether the page marked a probe's stall before the first frame drew, the stalls of
	 * the stored note at the first frame and at each calibration report before the calibration's end,
	 * whether the sketch built pipelines ahead, the stalls of the stored note as the page ends, and
	 * the stalls that the page counted, which are enough to stop later starts' builds ahead.
	 */
	stalls?: {
		atStart: number;
		probedBeforeFirstFrame: boolean;
		atFirstFrame: number;
		inReports: number[];
		builtAhead: boolean;
		atEnd: number;
		planted: number;
	};
	/** Whether the engine's calibration card showed, and whether it is still there. */
	cardSeen: boolean;
	cardLeft: boolean;
	notesAtFirstFrame: string[] | null;
	notesAfterWait?: string[] | null;
}

/** A report's settings as the engine holds them: JSON gives Infinity as null. */
function settingsOf(report: SketchReport): QualitySettings {
	const { maxPixelRatio } = report.settings;
	return { ...report.settings, maxPixelRatio: maxPixelRatio ?? Number.POSITIVE_INFINITY };
}

/**
 * The preset that the engine chose from the device and the crash notes, before the calibration
 * could lower it. A busy machine can draw even a light scene too slowly for the check.
 */
const chosen = (result: QualityResult) => result.mode.presetCheck?.from ?? result.mode.preset;

/** The stalls of the builds ahead that the page's stored note holds, or 0 without a note. */
const storedStallsOf = (page: Page) =>
	page.evaluate(() => {
		for (const [key, value] of Object.entries(localStorage))
			if (key.startsWith('null3d.builds-ahead-stall:'))
				return (JSON.parse(value) as { stalls: number }).stalls;
		return 0;
	});

/** The longest that the quality page may go without reporting a new step. */
const STALL_MS = 30_000;

/**
 * Opens the quality page with these switches, and returns its result. The calibration takes many
 * seconds on a slow GPU, so the wait goes on for as long as the page reports new steps. Each page
 * gives its test the time of two more waits, so a stuck page fails with its last steps before the
 * test's own limit ends it.
 */
async function openQuality(page: Page, query: string): Promise<QualityResult> {
	test.setTimeout(test.info().timeout + 2 * STALL_MS);
	await page.goto(`quality.html?${query}`);
	const result = await pageResultWhileProgressing<QualityResult>(page, STALL_MS);
	expect(result.error).toBeUndefined();
	return result;
}

/**
 * Prints when a first run's calibration came to each preset, in ms of its limit, and what each trial
 * measured. A calibration that ends without a trial of the next preset then shows where its time went.
 */
function reportFirstRun(
	gpu: string,
	{ calibration, mode: { preset, presetCheck } }: QualityResult,
) {
	const steps = calibration
		.filter((step, i) => i === 0 || step.preset !== calibration[i - 1]?.preset)
		.map((step) => `${step.preset} at ${Math.round(step.done)} ms`);
	const rounds = presetCheck?.rounds.map(
		(round) => `${round.preset} ${round.presentedFps}/${round.completedFps}`,
	);
	// Each switch's pipelines, and those of them that a stall held, after a slash.
	const switches = presetCheck?.rounds
		.slice(1)
		.map((round) => `${round.preset} ${round.pipelines ?? '-'}/${round.held ?? 0}`);
	console.log(
		`a first run on ${gpu} ends at ${preset}: ${steps.join(', ')}; frames per second shown and finished: ${rounds?.join(', ')}, target ${presetCheck?.targetFps}; pipelines built and held at each switch: ${switches?.join(', ') || 'none'}`,
	);
}

/**
 * The run whose result stays after the first run `first` of the game. A run whose time ended before it
 * had measured the next preset is repeated once, as on a slow test machine. The next start then
 * calibrates again, from the preset that held where one did, and the heavier preset of the two stays
 * unless the second run measured it.
 */
async function keptRun(page: Page, query: string, first: QualityResult): Promise<QualityResult> {
	if (!first.mode.presetCheck?.unfinished) return first;
	const second = await openQuality(page, query);
	reportFirstRun('its second start', second);
	const check = second.mode.presetCheck;
	expect(check).toMatchObject({ from: 'low', reused: false });
	const { preset } = first.mode;
	const heavier = QUALITY_PRESETS.indexOf(preset) > QUALITY_PRESETS.indexOf(second.mode.preset);
	const measured = check?.rounds.some((round) => round.preset === preset);
	return check?.unfinished && heavier && !measured ? first : second;
}

/**
 * The run of a game that plays at a preset which stays: its first run, or the start after a repeated
 * one. So a page that then dies in play dies at the stored preset.
 */
async function openCalibrated(page: Page, query: string): Promise<QualityResult> {
	const first = await openQuality(page, query);
	if (!first.mode.presetCheck?.unfinished) return first;
	await keptRun(page, query, first);
	return openQuality(page, query);
}

/** The check that a later start gives for a run whose result stays. */
const storedCheck = ({ mode }: QualityResult) =>
	({ ...mode.presetCheck, unfinished: undefined, reused: true }) as PresetCheck;

/** Crashes the page's renderer, as a phone does to a tab that uses too much memory. */
async function crash(context: BrowserContext, page: Page): Promise<TabStorage> {
	const storage = await page.evaluate(() => Object.entries(sessionStorage));
	const cdp = await context.newCDPSession(page);
	const crashed = page.waitForEvent('crash');
	// The renderer dies before it can answer the command.
	void cdp.send('Page.crash').catch(() => {});
	await crashed;
	await page.close();
	return storage;
}

/** What a tab keeps in its own storage, which outlives a page that dies in it. */
type TabStorage = [string, string][];

/**
 * A page that the player reloads in the tab that kept `storage` after its page died. Playwright
 * cannot load a crashed page again, so a new page gets that tab's storage, and the kind of that load,
 * before its own code runs. Without a storage, it is a page in a new tab.
 */
async function inTabOf(context: BrowserContext, storage: TabStorage): Promise<Page> {
	const page = await context.newPage();
	if (storage.length > 0)
		await page.addInitScript((items) => {
			for (const [key, value] of items) sessionStorage.setItem(key, value);
			const { prototype } = Reflect.get(globalThis, 'PerformanceNavigationTiming');
			Object.defineProperty(prototype, 'type', { value: 'reload' });
		}, storage);
	return page;
}

// Compatibility mode cannot multisample float targets, so it trades MSAA for FXAA only while light
// that needs HDR color will draw. Its presets stop at Medium, which draws no such light, so the
// sketch asks for High's. A light probe grid takes the place of the bounce light, so the frame keeps
// MSAA. A material that scatters needs the subsurface blur, so the frame takes FXAA even with the
// bounce light off.
test("compatibility mode keeps MSAA for the sketch's bounce light where a light probe grid lights the scene", async ({
	page,
}) => {
	const result = await openQuality(page, 'gpu=compat&preset=medium&scene=grid');
	expect([result.sketch.settings.bounceRays > 0, result.quality.antialias]).toEqual([true, 'msaa']);
});

test("compatibility mode takes FXAA for the sketch's subsurface blur where a material scatters, with the bounce light off", async ({
	page,
}) => {
	const result = await openQuality(page, 'gpu=compat&preset=medium&scene=scatter');
	expect(result.sketch.settings.subsurfaceSamples).toBeGreaterThan(0);
	expect(result.quality.antialias).toBe('fxaa');
});

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`?preset= fixes each preset up to the GPU path's highest on ${gpu}`, async ({ page }) => {
		for (const preset of ['low', 'medium', 'high', 'ultra']) {
			const result = await openQuality(page, `gpu=${gpu}&preset=${preset}`);
			const expected = gpu === 'compat' && preset !== 'low' ? 'medium' : preset;
			expect([preset, result.mode.preset, result.sketch.preset]).toEqual([
				preset,
				expected,
				expected,
			]);
			// WebGL2 has no compute passes, so occlusion culling on the GPU stays off there.
			const settings = presetSettings(
				expected as QualityPreset,
				gpu === 'webgl2' ? { gpuOcclusion: false } : {},
				result.tier,
			);
			expect(settingsOf(result.sketch)).toEqual(settings);
			expect(result.quality.antialias).toBe(settings.antialias);
			// The core took the preset's texture settings before the sketch's setup ran.
			expect(result.sketch.core).toEqual({
				uploadBudget: settings.uploadBytesPerFrame,
				maxAnisotropy: settings.maxAnisotropy,
			});
			expect(result.mode.memoryMaximumMiB).toBe(1024);
			// The switch fixes the preset for tests, so the start keeps no crash note.
			expect(result.mode.crashedStarts).toBe(0);
			expect(result.notesAtFirstFrame).toEqual([]);
		}
	});
}

test("the engine chooses High on a desktop's WebGPU and on its WebGL2, and calibrates from there", async ({
	page,
}) => {
	const webgpu = await openQuality(page, 'gpu=webgpu&key=desktop-webgpu');
	expect(webgpu.hints.coarsePointer).toBe(false);
	// A desktop calibrates its first run by default, as a phone does.
	expect(webgpu.mode.calibrates).toBe(true);
	expect(webgpu.calibration.length).toBeGreaterThan(0);
	// A desktop frees each texture's copy once its upload is done (D-164).
	expect(webgpu.mode.keepTextureCopies).toBe(false);
	// The calibration measures the chosen preset first, and the engine runs where it ended.
	expect(chosen(webgpu)).toBe('high');
	expect(webgpu.mode.presetCheck?.rounds[0]?.preset).toBe('high');
	expect(webgpu.mode.presetCheck?.endedAt).toBe(webgpu.mode.preset);
	const webgl2 = await openQuality(page, 'gpu=webgl2&key=desktop-webgl2');
	expect(chosen(webgl2)).toBe('high');
	// A desktop keeps the picture of its preset, so no governor runs on either path (D-474).
	expect(webgpu.sketch.settings.governor).toBe(false);
	expect(webgl2.sketch.settings.governor).toBe(false);
});

test('play with lasting headroom below the ceiling makes the next start calibrate again, and climb', async ({
	page,
}) => {
	test.setTimeout(test.info().timeout + 90_000);
	const key = 'null3d.calibration:webgpu:desktop-room';
	// A first run stores High; the store then says Medium, as a busy first run would have left it.
	const query = 'gpu=webgpu&target-fps=2&key=desktop-room';
	await openQuality(page, query);
	await page.evaluate((name) => {
		const stored = JSON.parse(localStorage.getItem(name) ?? '{}');
		stored.check.endedAt = 'medium';
		localStorage.setItem(name, JSON.stringify(stored));
	}, key);
	const watched = await openQuality(page, query);
	expect([watched.mode.preset, watched.mode.calibrates]).toEqual(['medium', false]);
	// The light scene holds the low target with the GPU far inside each frame, with no governor on a
	// desktop, so the mark comes after the watch's stretch.
	await page.waitForFunction(
		(name) => JSON.parse(localStorage.getItem(name) ?? '{}').room === true,
		key,
		{ timeout: 60_000 },
	);
	const again = await openQuality(page, query);
	expect(again.mode.calibrates).toBe(true);
	expect(again.mode.presetCheck?.rounds[0]?.preset).toBe('medium');
	expect(again.mode.preset).toBe('high');
	// The new result is at the ceiling, so the mark is gone and play watches no more.
	const stored = await page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? '{}'), key);
	expect([stored.room ?? false, stored.check.endedAt]).toEqual([false, 'high']);
});

test('a desktop that holds High stays there, and tries no Ultra', async ({ page }) => {
	// A low target holds on a slow test machine too.
	const result = await openQuality(page, 'gpu=webgpu&target-fps=2&key=desktop-first-run');
	expect(result.mode.presetCheck).toMatchObject({ from: 'high', reused: false, endedAt: 'high' });
	expect(result.mode.presetCheck?.rounds.map((round) => round.preset)).toEqual(['high']);
	expect(result.mode.preset).toBe('high');
});

test("a recording on a desktop lists the shader that scales a phone's picture", async ({
	page,
}) => {
	// No object casts a shadow here, because a caster's shader can have the same word.
	await page.goto('quality.html?gpu=webgpu&preset=high&permutations=record&hold=0');
	expect(await recordedWords(page)).toContain(PERMUTATION_UPSCALE);
});

for (const gpu of ['webgpu', 'webgl2'])
	test(`a recording on a desktop lists the shaders that a phone's governor fades levels with on ${gpu}`, async ({
		page,
	}) => {
		const sketch = encodeURIComponent('/tests/pages/sketches/asset-levels-sketch.ts?scene=grid');
		await page.goto(
			`image.html?gpu=${gpu}&preset=high&permutations=record&hold=0&size=320x180&sketch=${sketch}`,
		);
		const words = (await recordedWords(page)) as number[];
		expect(words.filter((word) => (word & PERMUTATION_LOD_FADE) !== 0)).not.toEqual([]);
	});

test.describe('on a phone', () => {
	test.use({
		viewport: { width: 412, height: 915 },
		contextOptions: { screen: { width: 412, height: 915 } },
		deviceScaleFactor: 2.625,
		isMobile: true,
		hasTouch: true,
	});

	test('the engine chooses Low from the coarse pointer and the small screen', async ({ page }) => {
		const result = await openQuality(page, 'gpu=webgpu&key=phone-choice');
		expect(result.hints).toMatchObject({ coarsePointer: true, screenMinEdge: 412 });
		// A phone keeps each texture's copy, so its maps come back after a GPU loss (D-164).
		expect(result.mode.keepTextureCopies).toBe(true);
		// The calibration starts from Low.
		expect(chosen(result)).toBe('low');
		expect(result.mode.presetCheck?.rounds[0]?.preset).toBe('low');
	});

	test('a phone calibrates its first run by default, and a named preset turns it off', async ({
		page,
	}) => {
		// A low target holds on a slow test machine too, so the calibration goes up from Low.
		const first = await openQuality(page, 'gpu=webgpu&target-fps=2&key=phone-default');
		expect(first.mode.calibrates).toBe(true);
		expect(first.mode.presetCheck).toMatchObject({ from: 'low', reused: false });
		expect(first.calibration.length).toBeGreaterThan(0);
		const named = await openQuality(page, 'gpu=webgpu&target-fps=2&key=phone-named&preset=low');
		expect(named.mode.calibrates).toBe(false);
		expect([named.mode.presetCheck, named.calibration]).toEqual([null, []]);
	});

	test("a later visit starts play at the render scale that the stored round's GPU time asks for", async ({
		page,
	}) => {
		test.skip(
			test.info().project.name.includes('swiftshader'),
			'a software GPU keeps the whole render scale, as the governor unit tests cover',
		);
		const key = 'null3d.calibration:webgpu:phone-scale';
		const query = 'gpu=webgpu&target-fps=2&key=phone-scale';
		await openQuality(page, query);
		// The store then says that Low held here with almost two frames of GPU time in each frame.
		await page.evaluate((name) => {
			const stored = JSON.parse(localStorage.getItem(name) ?? '{}');
			stored.check.endedAt = 'low';
			const slow = { presentedFps: 1, completedFps: 1, gpuMs: 900, cpuMs: 1 };
			Object.assign(stored.check.rounds[0], slow);
			localStorage.setItem(name, JSON.stringify(stored));
		}, key);
		const later = await openQuality(page, query);
		expect([later.mode.preset, later.mode.calibrates]).toEqual(['low', false]);
		// The light scene leaves room, so the governor can have raised the scale by a few steps.
		expect(later.quality.renderScale).toBeGreaterThanOrEqual(0.5);
		expect(later.quality.renderScale).toBeLessThan(0.8);
	});

	test('a later visit starts play at a higher render scale that an earlier visit settled at', async ({
		page,
	}) => {
		const key = 'null3d.calibration:webgpu:phone-settled';
		const query = 'gpu=webgpu&target-fps=2&key=phone-settled';
		await openQuality(page, query);
		const kept = () =>
			page.evaluate((name) => JSON.parse(localStorage.getItem(name) ?? '{}').scale, key);
		// The light scene holds the whole scale, which play stores once no step came for a while.
		await expect.poll(kept, { timeout: 60_000 }).toBe(1000);
		await page.evaluate((name) => {
			const stored = JSON.parse(localStorage.getItem(name) ?? '{}');
			// A round that asks for the lowest scale, though play settled near the whole one.
			stored.check.endedAt = 'low';
			const slow = { presentedFps: 1, completedFps: 1, gpuMs: 900, cpuMs: 1 };
			Object.assign(stored.check.rounds[0], slow);
			localStorage.setItem(name, JSON.stringify({ ...stored, scale: 900 }));
		}, key);
		const later = await openQuality(page, query);
		expect(later.mode.calibrates).toBe(false);
		expect(later.quality.renderScale).toBeGreaterThanOrEqual(0.9);
	});

	for (const [gpu, climb] of [
		['webgpu', ['low', 'medium', 'high']],
		['compat', ['low', 'medium']],
		['webgl2', ['low', 'medium', 'high']],
	] as const)
		test(`a fast GPU climbs to its ceiling within the 6 seconds, with each switch built ahead, on ${gpu}`, async ({
			page,
		}) => {
			// A target that every preset holds on this computer's GPU, so each round passes and the
			// calibration climbs as far as its ceiling.
			const result = await openQuality(page, `gpu=${gpu}&target-fps=2&key=phone-climb`);
			reportFirstRun(gpu, result);
			const { presetCheck } = result.mode;
			const top = climb.at(-1);
			expect(presetCheck).toMatchObject({ from: 'low', reused: false, endedAt: top });
			expect(presetCheck?.unfinished).toBeFalsy();
			const rounds = presetCheck?.rounds ?? [];
			expect(rounds.map((round) => round.preset)).toEqual(climb);
			// The load built the heavier presets' pipelines, so their switches built none. Where
			// programs compile in the frame, as on WebGL2 without parallel compiles, no build ahead
			// runs, since it would stop the thread that draws, and each switch builds its own.
			if (result.backgroundCompiles)
				expect(rounds.slice(1).map((round) => round.pipelines)).toEqual(
					climb.slice(1).map(() => 0),
				);
			else expect(result.builtAhead).toBe(false);
			// The calibration came to its ceiling, and measured it, inside its limit.
			const reached = result.calibration.find((step) => step.preset === top);
			expect(reached?.done).toBeLessThan(CALIBRATION_LIMIT_MS);
			expect(result.mode.preset).toBe(top);
		});

	for (const gpu of ['webgpu', 'webgl2'] as const)
		for (const [when, switches] of [
			['before play', ''],
			['after its named work', '&calibrate=grown'],
		] as const)
			test(`an add-on that makes a pass from Medium up has it built ahead, so no switch builds one, ${when} on ${gpu}`, async ({
				page,
			}) => {
				const result = await openQuality(
					page,
					`gpu=${gpu}&target-fps=2&key=phone-addon&addon=wind${switches}`,
				);
				reportFirstRun(gpu, result);
				const rounds = result.mode.presetCheck?.rounds ?? [];
				expect(rounds[0]?.preset).toBe('low');
				// Where the reading of Low's frames during the load found no room, the calibration's
				// first round of Low after the load replaces it once that round leaves room, and the
				// builds ahead then run. A GPU that other work keeps busy leaves no room in either, and
				// then nothing builds ahead. A verdict must match its reading's cost against its line.
				const room = result.mode.presetCheck?.times?.room;
				const noRoom = room !== undefined && !room.found;
				if (room) expect(room.found).toBe(roomCostMs(room) <= roomLineMs(room));
				// Where pipelines compile in the background and Low left room, the load built Medium's
				// pass ahead, so its switch built nothing and its round came. Elsewhere nothing builds
				// ahead, and Medium's switch builds its own pipelines. A GPU that compiles a pipeline at
				// its first draw, as the software GPU does, stops the frames meanwhile, and once that
				// leaves no room for a whole round in the time left, Medium gives none and Low stays.
				// Such a stop during a build ahead is a stall: the frames that build ahead after it
				// hold their pipelines, and each switch builds exactly those, and no others.
				if (result.backgroundCompiles && !noRoom) {
					expect(rounds.map((round) => round.preset).slice(0, 2)).toEqual(['low', 'medium']);
					expect(rounds.slice(1).map((round) => round.pipelines)).toEqual(
						rounds.slice(1).map((round) => round.held ?? 0),
					);
					if (rounds.some((round) => round.held !== undefined))
						expect(await storedStallsOf(page)).toBeGreaterThan(0);
				} else {
					expect(result.builtAhead).toBe(false);
					const presets = rounds.map((round) => round.preset);
					if (presets.length > 1) expect(presets.slice(0, 2)).toEqual(['low', 'medium']);
					else {
						expect(presets).toEqual(['low']);
						expect([result.mode.preset, result.mode.presetCheck?.endedAt]).toEqual(['low', 'low']);
					}
				}
			});

	test('Low draws with MSAA on WebGPU where the samples stay in tile memory, and else with FXAA', async ({
		page,
	}) => {
		const webgpu = await openQuality(page, 'gpu=webgpu&preset=low');
		const mode = webgpu.transientAttachments ? 'msaa' : 'fxaa';
		expect([webgpu.sketch.settings.antialias, webgpu.quality.antialias]).toEqual([mode, mode]);
		const asked = await openQuality(page, 'gpu=webgpu&preset=low&aa=fxaa');
		expect([asked.sketch.settings.antialias, asked.quality.antialias]).toEqual(['fxaa', 'fxaa']);
		const webgl2 = await openQuality(page, 'gpu=webgl2&preset=low');
		expect(webgl2.quality.antialias).toBe('fxaa');
	});

	test('Low leaves MSAA for FXAA once a frame copies its scene, where the engine chose MSAA', async ({
		page,
	}) => {
		const chosen = await openQuality(page, 'gpu=webgpu&preset=low&glass');
		test.skip(!chosen.transientAttachments, 'this GPU keeps no samples in tile memory');
		expect(chosen.glass).toEqual({ before: 'msaa', after: 'fxaa' });
		// Glass, scene-depth and decal materials that no object takes make no frame copy its scene.
		const unused = await openQuality(page, 'gpu=webgpu&preset=low&glass=unused');
		expect(unused.glass).toEqual({ before: 'msaa', after: 'msaa' });
		const asked = await openQuality(page, 'gpu=webgpu&preset=low&aa=msaa&glass');
		expect(asked.glass).toEqual({ before: 'msaa', after: 'msaa' });
		const medium = await openQuality(page, 'gpu=webgpu&preset=medium&glass');
		expect(medium.glass).toEqual({ before: 'msaa', after: 'msaa' });
	});

	for (const [gpu, highest] of [
		['webgpu', 'high'],
		['compat', 'medium'],
		['webgl2', 'high'],
	] as const)
		test(`a first run calibrates the preset once, for 6 seconds at most, on ${gpu}`, async ({
			page,
		}) => {
			// A low target holds on a slow test machine too, so the calibration goes up from Low.
			const query = `gpu=${gpu}&target-fps=2&key=calibrated`;
			const first = await openQuality(page, query);
			reportFirstRun(gpu, first);
			const { preset, presetCheck } = first.mode;
			expect(presetCheck).toMatchObject({ from: 'low', reused: false, endedAt: preset });
			expect(presetCheck?.rounds[0]?.preset).toBe('low');
			expect(QUALITY_PRESETS.indexOf(preset)).toBeLessThanOrEqual(QUALITY_PRESETS.indexOf(highest));
			// The setup ran at the device's preset, and the sketch plays at the calibrated one.
			expect([first.sketch.preset, first.played.preset]).toEqual(['low', preset]);
			const { calibration } = first;
			expect(
				calibration.map(({ done, total }) => done <= total && total === CALIBRATION_LIMIT_MS),
			).not.toContain(false);
			expect(calibration.at(-1)).toMatchObject({ done: CALIBRATION_LIMIT_MS, preset });
			expect([first.cardSeen, first.cardLeft]).toEqual([true, false]);
			// The next start plays at once, under the game's name and not the sketch's address.
			const kept = await keptRun(page, query, first);
			// The calibration went up from Low, in the first run or in the second after a short time.
			expect(kept.mode.presetCheck?.rounds.length).toBeGreaterThan(1);
			const later = await openQuality(page, query);
			expect(later.mode.presetCheck).toEqual(storedCheck(kept));
			expect([later.mode.preset, later.sketch.preset]).toEqual(Array(2).fill(kept.mode.preset));
			// Both starts play with the same settings.
			expect(kept.played.settings).toEqual(later.sketch.settings);
			expect([later.calibration, later.cardSeen]).toEqual([[], false]);
		});

	test('a game whose calibration code does not arrive plays, and keeps its stored result', async ({
		page,
	}) => {
		const query = 'gpu=webgl2&target-fps=2&key=lost';
		const kept = await keptRun(page, query, await openQuality(page, query));
		const { preset } = kept.mode;
		expect(preset).not.toBe('low');
		const firstRunCode = /\/first-run[^/?]*\.[jt]s(\?|$)/;
		let refused = 0;
		await routeUntilEnded(page, firstRunCode, (route) => {
			refused++;
			return route.abort();
		});
		// The start plays at the device's preset, and no check of either kind measures it.
		const without = await openQuality(page, query);
		expect(refused).toBeGreaterThan(0);
		expect([without.mode.preset, without.mode.presetCheck]).toEqual(['low', null]);
		expect([without.calibration, without.cardSeen]).toEqual([[], false]);
		endRoutes(page);
		const later = await openQuality(page, query);
		expect(later.mode.presetCheck).toEqual(storedCheck(kept));
		expect([later.mode.preset, later.calibration]).toEqual([preset, []]);
	});

	for (const gpu of ['webgpu', 'webgl2'] as const)
		test(`a sketch calibrates its first run during play on ${gpu}`, async ({ page }) => {
			const query = `gpu=${gpu}&target-fps=2&key=menu&calibrate=call`;
			const first = await openQuality(page, query);
			reportFirstRun(gpu, first);
			// The start plays at Low and measures nothing until the sketch asks.
			expect([first.sketch.preset, first.presetCheckAtStart, first.calibrationAtStart]).toEqual([
				'low',
				null,
				0,
			]);
			const { preset, presetCheck } = first.mode;
			expect(presetCheck).toMatchObject({ from: 'low', reused: false, endedAt: preset });
			expect(first.calibrated).toMatchObject({ preset, choice: 'auto', measured: true });
			expect([first.cardSeen, first.cardLeft]).toEqual([true, false]);
			// The next start has the result, so the sketch's call measures nothing.
			const stayed = await keptRun(page, query, first);
			// The calibration went up from Low, in the first run or in the second after a short time.
			expect(stayed.mode.presetCheck?.rounds.length).toBeGreaterThan(1);
			const kept = stayed.mode.preset;
			const later = await openQuality(page, query);
			expect(later.sketch.preset).toBe(kept);
			expect(later.calibrated).toMatchObject({ preset: kept, measured: false });
			expect(later.calibration).toEqual([]);
		});

	for (const gpu of ['webgpu', 'webgl2'] as const)
		test(`a first run measures the scene once its named work has ended on ${gpu}`, async ({
			page,
		}) => {
			const query = `gpu=${gpu}&target-fps=2&key=grown&calibrate=grown`;
			const first = await openQuality(page, query);
			reportFirstRun(gpu, first);
			const { preset, presetCheck } = first.mode;
			// The start resolves and plays without a measurement, and the scene then settles during
			// play with its full textures. The settled signal comes after the calibration.
			expect([first.presetCheckAtStart, first.grown?.reportsBefore]).toEqual([null, 0]);
			expect(first.grown?.reports).toBeGreaterThan(1);
			expect(first.grown?.checkAtSettled).toEqual(presetCheck);
			expect(presetCheck).toMatchObject({ from: 'low', reused: false, endedAt: preset });
			expect([first.cardSeen, first.cardLeft]).toEqual([true, false]);
			const stayed = await keptRun(page, query, first);
			// The calibration went up from Low, in the first run or in the second after a short time.
			expect(stayed.mode.presetCheck?.rounds.length).toBeGreaterThan(1);
			const kept = stayed.mode.preset;
			const later = await openQuality(page, query);
			expect([later.sketch.preset, later.calibration]).toEqual([kept, []]);
		});

	test('the stalls of the builds ahead are stored as the calibration reports and as the scene settles, and stop the next start building ahead', async ({
		page,
	}) => {
		// The scene settles after the calibration, so a calibration report that sees the stored note
		// shows that a page that closes during the calibration keeps the stalls.
		const query = 'gpu=webgpu&target-fps=2&key=stalls&calibrate=grown';
		const first = await openQuality(page, `${query}&stall=plant`);
		expect(first.stalls?.builtAhead).toBe(true);
		const planted = first.stalls?.planted ?? 0;
		expect(planted).toBeGreaterThan(0);
		expect(first.stalls?.inReports).toContain(planted);
		const next = await openQuality(page, `${query}&stall=read`);
		// The next start holds every build ahead from its first frame. Its passes, where the
		// calibration reaches them before it ends, only count what each switch will build.
		expect(next.stalls?.atStart).toBe(1);
		// A start at a named preset runs no calibration, so its stalls are stored as it settles.
		const settled = await openQuality(page, `${query}&stall=fresh&option=low`);
		expect(settled.stalls).toMatchObject({ atStart: 0, inReports: [], atEnd: planted });
	});

	test('a stall that the probe found before the first frame is stored at the first frame', async ({
		page,
	}) => {
		const result = await openQuality(page, 'gpu=webgpu&key=probe-stall&stall=probe');
		expect(result.stalls?.probedBeforeFirstFrame).toBe(true);
		// Nothing showed the stall, so one is enough: the page stores the count that stops the next
		// start's builds ahead.
		expect(result.stalls?.atFirstFrame).toBe(2);
	});

	test("a start at the player's pick measures nothing, 'auto' runs an unfinished calibration's preset, and the next start goes on from it", async ({
		page,
	}) => {
		// A first run whose time ended before it had measured High, and a pick that came after it.
		await page.addInitScript(() => {
			if (localStorage.length > 0) return;
			const round = (preset: string) => ({ preset, presentedFps: 60, completedFps: 60 });
			const unfinished = {
				from: 'low',
				targetFps: 60,
				rounds: [round('low'), round('medium')],
				reused: false,
				endedAt: 'medium',
				unfinished: true,
			};
			localStorage.setItem(
				'null3d.calibration:webgpu:unfinished',
				JSON.stringify({ ended: false, loads: 0, unfinished }),
			);
			localStorage.setItem('null3d.preset:unfinished', 'high');
		});
		const query = 'gpu=webgpu&target-fps=2&key=unfinished';
		const first = await openQuality(page, `${query}&pick=auto`);
		expect([first.sketch.preset, first.mode.presetCheck, first.calibration]).toEqual([
			'high',
			null,
			[],
		]);
		expect(first.picked).toMatchObject({ preset: 'medium', choice: 'auto' });
		// Without a pick the game calibrates once more. Medium held, so the start begins there and
		// tries High next, with the earlier rounds first.
		const second = await openQuality(page, query);
		expect(second.calibration[0]?.preset).toBe('medium');
		expect(second.mode.presetCheck).toMatchObject({ from: 'low', reused: false });
		const measured = second.mode.presetCheck?.rounds.map((round) => round.preset);
		expect(measured?.slice(0, 3)).toEqual(['low', 'medium', 'high']);
	});

	test('a first run whose scene never settles keeps no crash note during play', async ({
		page,
	}) => {
		const query = 'gpu=webgl2&key=never&calibrate=never&wait=7000';
		const result = await openQuality(page, query);
		expect(result.notesAtFirstFrame).toHaveLength(1);
		expect(result.notesAfterWait).toEqual([]);
		expect([result.mode.presetCheck, result.calibration]).toEqual([null, []]);
	});

	test('a game that dies in its tab at its calibrated preset starts lighter once, never for good', async ({
		context,
	}) => {
		// Each page plays past the first seconds, which the crash note covers, before it dies.
		const query = 'gpu=webgpu&target-fps=2&key=ends&wait=7000';
		const presets: QualityPreset[] = [];
		const notes: string[][] = [];
		let tab: TabStorage = [];
		for (let k = 0; k < 4; k++) {
			const page = await inTabOf(context, tab);
			const { mode } = await openCalibrated(page, query);
			expect(mode.crashedStarts).toBe(0);
			presets.push(mode.preset);
			tab = await crash(context, page);
			notes.push(tab.map(([key]) => key.split(':')[0] ?? ''));
		}
		const [first = 'low'] = presets;
		expect(first).not.toBe('low');
		expect(notes).toEqual(Array(4).fill(['null3d.play']));
		expect(presets).toEqual([first, lowered(first, 1), first, lowered(first, 1)]);
	});

	test('a page that vanishes with its tab during play changes nothing', async ({ context }) => {
		const query = 'gpu=webgpu&target-fps=2&key=closes&wait=7000';
		const presets: QualityPreset[] = [];
		for (let k = 0; k < 3; k++) {
			const page = await context.newPage();
			presets.push((await openCalibrated(page, query)).mode.preset);
			await crash(context, page);
		}
		expect(new Set(presets).size).toBe(1);
	});

	test.describe('a page that vanishes while the calibration tries a heavier preset', () => {
		const TRIAL = 'gpu=webgpu&target-fps=2&key=trial';
		/** Opens the game, and lets its page crash once a preset held and the next one is on trial. */
		const vanish = async (context: BrowserContext) => {
			const page = await context.newPage();
			await page.goto(`quality.html?${TRIAL}`);
			await page.waitForFunction(
				() =>
					Object.entries(localStorage).some(
						([key, value]) =>
							key.startsWith('null3d.calibration:') &&
							['"endedAt"', '"ended":false', '"running"'].every((part) => value.includes(part)),
					),
				undefined,
				{ timeout: STALL_MS, polling: 20 },
			);
			await crash(context, page);
		};
		/** Whether the next start runs a stored preset. The player then closes its tab. */
		const reused = async (context: BrowserContext) => {
			const page = await context.newPage();
			const { mode } = await openQuality(page, TRIAL);
			await page.close();
			return mode.presetCheck?.reused;
		};

		test('rests once, then twice, and calibrates again each time', async ({ context }) => {
			await vanish(context);
			expect(await reused(context)).toBe(true);
			await vanish(context);
			expect([await reused(context), await reused(context)]).toEqual([true, true]);
			await vanish(context);
		});
	});

	test('a game with a screen of its own turns the calibration card off', async ({ page }) => {
		const result = await openQuality(page, 'gpu=webgl2&card=off');
		expect(result.calibration.length).toBeGreaterThan(1);
		expect(result.cardSeen).toBe(false);
	});

	test('the governor runs on a phone at every preset (D-474)', async ({ page }) => {
		for (const preset of ['low', 'high'])
			expect([
				preset,
				(await openQuality(page, `gpu=webgpu&preset=${preset}`)).sketch.settings.governor,
			]).toEqual([preset, true]);
	});
});

test('the preset option names the preset, and compatibility mode still caps it', async ({
	page,
}) => {
	expect((await openQuality(page, 'gpu=webgpu&option=ultra')).mode.preset).toBe('ultra');
	expect((await openQuality(page, 'gpu=webgpu&option=low')).mode.preset).toBe('low');
	expect((await openQuality(page, 'gpu=webgl2&option=ultra')).mode.preset).toBe('ultra');
	expect((await openQuality(page, 'gpu=compat&option=ultra')).mode.preset).toBe('medium');
	// The switch wins over the option.
	expect((await openQuality(page, 'gpu=webgpu&option=low&preset=high')).mode.preset).toBe('high');
	// The engine checks only a preset that it chose itself.
	expect((await openQuality(page, 'gpu=webgpu&option=high')).mode.presetCheck).toBeNull();
});

test('a preset option that names no preset fails the start with E1213', async ({ page }) => {
	await page.goto('quality.html?gpu=webgpu&option=epic');
	const result = await pageResult<{ ok: boolean; error?: string }>(page, 30_000);
	expect(result.ok).toBe(false);
	expect(result.error).toContain(
		`E1213: createEngine() got the preset "epic", which is not 'auto', 'low', 'medium', 'high' or 'ultra'.`,
	);
});

test('each start that crashed the tab makes the next start lighter', async ({ context }) => {
	// Each page crashes right after its first frame, before its note leaves. Each start calibrates
	// afresh, so the preset that the engine chose shows in each.
	const FRESH = 'gpu=webgpu&check=fresh';
	const first = await context.newPage();
	const normalStart = await openQuality(first, FRESH);
	expect([chosen(normalStart), normalStart.mode.crashedStarts]).toEqual(['high', 0]);
	await crash(context, first);

	const second = await context.newPage();
	const afterOne = await openQuality(second, FRESH);
	expect([chosen(afterOne), afterOne.mode.crashedStarts]).toEqual(['medium', 1]);
	await crash(context, second);

	// After two crashes on WebGPU, a page that leaves the GPU path to the engine gets WebGL2.
	const third = await context.newPage();
	const afterTwo = await openQuality(third, 'check=fresh');
	expect([afterTwo.mode.preset, afterTwo.mode.crashedStarts, afterTwo.tier]).toEqual([
		'low',
		2,
		'webgl2',
	]);
	// This start is in the lowest tier, which only the governor can leave, so it runs here too.
	expect(afterTwo.sketch.settings.governor).toBe(true);
	await third.close();

	// The third start closed the page normally, so the next start is a normal one again.
	const fourth = await context.newPage();
	const normal = await openQuality(fourth, FRESH);
	expect([chosen(normal), normal.mode.crashedStarts]).toEqual(['high', 0]);
	await fourth.close();
});

test('the crash note leaves once the engine has drawn for its first seconds', async ({ page }) => {
	const result = await openQuality(page, 'gpu=webgpu&wait=6000');
	expect(result.notesAtFirstFrame).toHaveLength(1);
	expect(result.notesAfterWait).toEqual([]);
});

test('storage that the browser refuses counts as a normal start', async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(globalThis, 'localStorage', {
			get() {
				throw new DOMException('The storage is blocked.', 'SecurityError');
			},
		});
	});
	const result = await openQuality(page, 'gpu=webgpu');
	expect([chosen(result), result.mode.crashedStarts]).toEqual(['high', 0]);
	expect(result.notesAtFirstFrame).toBeNull();
});

test('a later start takes the stored calibration, and ?check=fresh measures again', async ({
	page,
}) => {
	const measured = await openQuality(page, 'gpu=webgpu&key=stored');
	const check = measured.mode.presetCheck;
	expect(check?.reused).toBe(false);
	const later = await openQuality(page, 'gpu=webgpu&key=stored');
	expect(later.mode.calibrates).toBe(false);
	expect(later.presetCheckAtStart).toEqual(storedCheck(measured));
	// The setup already runs the preset that the calibration chose, with the settings it leaves.
	const { preset } = measured.mode;
	expect([later.mode.preset, later.sketch.preset]).toEqual([preset, preset]);
	expect(settingsOf(later.sketch)).toEqual(checkedSettings('high', preset));
	const fresh = await openQuality(page, 'gpu=webgpu&key=stored&check=fresh');
	expect(fresh.mode.presetCheck?.reused).toBe(false);
});

// The sketch's thread hands the change to the page, which sizes the canvas: through a message
// from a worker, or at once where the page runs the sketch.
for (const mode of ENGINE_MODES) {
	test(`a sketch changes its pixel ratio cap, and hears of the change, ${mode.name}`, async ({
		page,
	}) => {
		const result = await openQuality(
			page,
			`gpu=webgpu&preset=high&set=${JSON.stringify({ maxPixelRatio: 1.25 })}&${mode.query}`,
		);
		expect(result.changed?.settings).toEqual({
			...presetSettings('high'),
			maxPixelRatio: 1.25,
			minPixelRatio: 1,
		});
		expect(result.refused).toBeUndefined();
	});
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a sketch changes its texture settings during play, and the core takes them on ${gpu}`, async ({
		page,
	}) => {
		const changes = { maxAnisotropy: 2, uploadBytesPerFrame: 1024 * 1024 };
		const result = await openQuality(
			page,
			`gpu=${gpu}&preset=medium&set=${JSON.stringify(changes)}`,
		);
		expect(result.changed?.settings).toEqual({
			...presetSettings('medium', {}, gpu),
			...changes,
		});
		expect(result.changed?.core).toEqual({ uploadBudget: 1024 * 1024, maxAnisotropy: 2 });
	});
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the page reads what the frames draw with, and ?aa= and ?min-ratio= change it on ${gpu}`, async ({
		page,
	}) => {
		const query = `gpu=${gpu}&preset=low&tier=lowest`;
		const { quality } = await openQuality(page, query);
		expect(quality).toEqual({
			preset: 'low',
			antialias: 'fxaa',
			antialiasSettled: true,
			pixelRatio: 1,
			renderScale: 0.333,
			lowestTier: true,
		});
		const held = await openQuality(page, `${query}&aa=msaa&min-ratio=1`);
		expect(held.quality).toEqual({
			...quality,
			antialias: 'msaa',
			renderScale: 1,
		});
		expect(held.sketch.settings.minPixelRatio).toBe(1);
	});
}

test("a sketch's own upload budget stays until the setting changes", async ({ page }) => {
	const own = 2048;
	const kept = await openQuality(
		page,
		`gpu=webgpu&preset=low&budget=${own}&set=${JSON.stringify({ maxAnisotropy: 1 })}`,
	);
	expect(kept.changed?.core).toEqual({ uploadBudget: own, maxAnisotropy: 1 });
	const replaced = await openQuality(
		page,
		`gpu=webgpu&preset=low&budget=${own}&set=${JSON.stringify({ uploadBytesPerFrame: 65_536 })}`,
	);
	expect(replaced.changed?.core).toEqual({ uploadBudget: 65_536, maxAnisotropy: 2 });
});

test('a sketch that changes a setting the engine does not take gets E1213', async ({ page }) => {
	// A fixed preset skips the calibration, whose lower preset on a slow machine is a change too.
	const result = await openQuality(
		page,
		`gpu=webgpu&preset=high&set=${JSON.stringify({ shadows: 2 })}`,
	);
	expect(result.changed).toBeUndefined();
	// The fix text loads on the error's first use, so the message may gain its "See" link after it
	// is thrown; the hint is not what this test checks.
	const refused = (result.refused ?? '').replace(/ See https:\/\/\S+$/, '');
	expect(refused).toContain(
		'E1213: quality.set() got "shadows", which is not a setting it takes. It takes maxPixelRatio, minPixelRatio, minRenderScale, maxRenderScale, maxAnisotropy, textureMemoryMiB, uploadBytesPerFrame, shadowFilter, softShadowSamples, farCascadeInterval, followMovingCasters, farAnimationInterval, shadowCascadeBlend, castShadows, bloomSize, bloom, aoScale, contactShadowSteps, dofSamples, motionBlurSamples, subsurfaceSamples, ssrScale, ssrSteps, bounceRays, exposureMeter, fogSlices, reflectionScale, probeSize, areaLights, softParticles, lodThreshold, lodShadowThreshold, cardThinning, lodFade, physicalSky, cloudSteps, softwareOcclusion, parallax, governor, governorLevels, depthPrepass or lightFit.',
	);
});

test("the page's antialias option replaces the preset's mode, which a sketch cannot change", async ({
	page,
}) => {
	const result = await openQuality(
		page,
		`gpu=webgpu&preset=low&antialias=msaa&set=${JSON.stringify({ antialias: 'fxaa' })}`,
	);
	expect([result.mode.preset, result.sketch.settings.antialias]).toEqual(['low', 'msaa']);
	expect(result.changed).toBeUndefined();
	expect(result.refused).toContain(
		'E1213: quality.set() got antialias, which changes only with the preset. Set it with the antialias option of createEngine().',
	);
});

const heavySpheres = process.env.CI ? HEAVY_SPHERES_SOFTWARE : HEAVY_SPHERES;

for (const [gpu, highest] of [
	['webgpu', 'high'],
	['compat', 'medium'],
	['webgl2', 'high'],
] as const) {
	test(`the calibration steps down from the preset of a scene too heavy for the GPU on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		const result = await openQuality(page, `gpu=${gpu}&spheres=${heavySpheres}`);
		expect(heavyCheckProblems(result.mode, highest)).toEqual([]);
	});
}

/** Opens the page that changes the preset with these switches, and returns its result. */
async function openPresetChange(page: Page, query: string): Promise<PresetChangeResult> {
	await page.goto(`preset-change.html?${query}`);
	const result = await pageResult<PresetChangeResult & { error?: string }>(page, 60_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const { gpu, mode } of modeCells()) {
	test(`setPreset changes every setting and draws no frame without its pipelines on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		const result = await openPresetChange(
			page,
			[`gpu=${gpu}`, ...presetChangeSwitches(PRESET_CHANGE), mode.query].join('&'),
		);
		expect(presetChangeProblems(result, PRESET_CHANGE.from, PRESET_CHANGE.to)).toEqual([]);
	});
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
	test(`setPreset goes up from Low with a start at Low's settings on ${gpu}`, async ({ page }) => {
		const up = { from: 'low', to: gpu === 'compat' ? 'medium' : 'high' } as const;
		const result = await openPresetChange(
			page,
			[`gpu=${gpu}`, ...presetChangeSwitches(up)].join('&'),
		);
		expect(presetChangeProblems(result, up.from, up.to)).toEqual([]);
	});

	test(`a new pipeline without a warm-up skips the draws that need it on ${gpu}`, async ({
		page,
	}) => {
		// This shows that the counter finds frames that drew without their pipelines. CI's software
		// GPU often builds the pipeline before the next frame, so no frame skips a draw there.
		test.skip(Boolean(process.env.CI), 'the software GPU builds pipelines before the next frame');
		const result = await openPresetChange(page, `gpu=${gpu}&swap`);
		expect(result.pipelines).toBeGreaterThan(0);
		expect(result.skippedDraws).toBeGreaterThan(0);
	});
}
