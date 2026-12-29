// A moving caster's shadow follows it in a far cascade that keeps its layer for several frames.
// The shadow contact sketch drives a dynamic box past still ones, live, in the last of three
// cascades. The box moves a fixed step in each frame, so a slow GPU reads it where a fast one does.
// Each frame read back gives the offset between the box and its shadow. With far cascades that
// draw in every frame, the offset stays nearly the same. With far cascades that draw once in 8
// frames, it may stray by one texel of the map more, as a cascade draws out of its turn once a
// caster moved by more than that. A layer kept for its whole turn would show the shadow where the
// box stood then, up to 7 frames of driving behind it. Hold mode cannot show this, as it draws one
// frame, in which every cascade draws. On both GPU paths.
//
// The sketch first sets `followMovingCasters` itself. Then each preset runs with its own setting,
// far cascades every 8th frame (the governor's longest interval), and frames read one after
// another, so a preset whose far cascades kept their turns around moving casters fails. The box
// drives in the last of the sketch's three cascades, past any preset's nearest one.
//
// A caster that sways in place lets a far cascade keep its turns, as long as its material says how
// fast it moves. Its shadow may then trail it by one texel of the map and no more. A material that
// says too low a speed leaves the shadow farther behind, which shows that the test sees a trail.
//
// Each test opens its own pages, so the tests run in parallel, and CI's shards can split them.
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Result {
	error?: string;
	tier: string;
	preset: string;
	offsets: (number | null)[];
}

/**
 * How far, in pixels, a frame's offset may stray from the median of every-frame cascades. The
 * offset depends on where the box is: the shadow's edges step across the far cascade's coarse
 * texels, and the box's top stands nearer the camera than the ground. So a shadow that follows its
 * box still strays by up to about a texel. A shadow two or more frames behind strays by more.
 */
const MAX_STRAY = 5;

/**
 * One texel of the last cascade's map in the picture, in pixels, rounded up: the most that a shadow
 * may trail its caster in a layer that a far cascade keeps.
 */
const TEXEL = 5;

/** As `MAX_STRAY`, for a frame that may show a kept layer. */
const MAX_KEPT_STRAY = MAX_STRAY + TEXEL;

/**
 * The presets that each GPU path runs: WebGL2 runs none above Medium. SwiftShader takes minutes for
 * each, so it runs Low, whose own setting once left the shadow behind, and High. The unit tests of
 * the presets (`packages/engine/src/quality/presets.test.ts`) hold every preset's
 * `followMovingCasters`.
 */
const PRESETS = SOFTWARE_GPU
	? ({ webgpu: ['high'], webgl2: ['low'] } as const)
	: ({ webgpu: ['low', 'medium', 'high', 'ultra'], webgl2: ['low', 'medium'] } as const);

/** Frames that a preset's run reads back, one after another, and how long the page may take. */
const PRESET_READS = 60;
const PRESET_RUN_MS = 100_000;
/**
 * Frames that a preset's run reads back on SwiftShader: three cycles of the far cascades' 8 frames,
 * so 21 frames still show a kept layer. Each read draws a frame twice on the software GPU, and on
 * CI's slowest machines the full count took nearly all of the page's time.
 */
const SWIFTSHADER_PRESET_READS = 24;

/**
 * How long a preset's run may take on SwiftShader. Each read draws a frame twice there, and the
 * heaviest preset of a slow CI machine went past the real GPU's window while still drawing. Each
 * test opens two pages with this wait, so the limit stays within five minutes.
 */
const SWIFTSHADER_PRESET_RUN_MS = 140_000;
/** Frames that a swaying caster's run reads back where it is not on SwiftShader. */
const SWAY_READS = 24;
/**
 * Frames that a swaying caster's run reads back on SwiftShader: two cycles of the far cascades' 8
 * frames, long enough for a kept layer to show its trail.
 */
const SWIFTSHADER_SWAY_READS = 16;

/** How long a preset's run may take in the environment that the test runs in. */
const presetRunMs = (testInfo: TestInfo) =>
	testInfo.project.name === 'chromium-swiftshader' ? SWIFTSHADER_PRESET_RUN_MS : PRESET_RUN_MS;

/** The frames that a preset's run reads back in the environment that the test runs in. */
const presetReads = (testInfo: TestInfo) =>
	testInfo.project.name === 'chromium-swiftshader' ? SWIFTSHADER_PRESET_READS : PRESET_READS;

/** The frames that a swaying caster's run reads back in the environment that the test runs in. */
const swayReads = (testInfo: TestInfo) =>
	testInfo.project.name === 'chromium-swiftshader' ? SWIFTSHADER_SWAY_READS : SWAY_READS;

/** The wait that one page gets, unless its run names another. */
const PAGE_WAIT_MS = 120_000;

/**
 * The offsets that a page of the shadow state reports, each a frame's offset. `timeoutMs` is the
 * page's wait: CI's software GPU drew the far cascade's two pages in 1.2 minutes in one run, and
 * cut one of them at 60 seconds in another, so each page gets twice the whole earlier figure.
 */
async function offsets(
	page: Page,
	gpu: string,
	far: number,
	switches = '',
	timeoutMs = PAGE_WAIT_MS,
): Promise<number[]> {
	await page.goto(`moving-shadow.html?gpu=${gpu}&far=${far}${switches}`);
	const result = await pageResult<Result>(page, timeoutMs);
	expect(result.error).toBeUndefined();
	const preset = new URLSearchParams(switches).get('preset');
	if (preset) expect(result.preset, 'the page runs the preset it asks for').toBe(preset);
	const found = result.offsets.filter((offset): offset is number => offset !== null);
	expect(found, 'every frame shows the box and its shadow').toHaveLength(result.offsets.length);
	return found;
}

const median = (values: number[]) =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a moving caster's shadow follows it in a far cascade on ${gpu}`, async ({ page }) => {
		// Two page loads, each waiting at most PAGE_WAIT_MS.
		test.setTimeout(2 * PAGE_WAIT_MS);
		const everyFrame = await offsets(page, gpu, 1);
		const expected = median(everyFrame);

		for (const offset of everyFrame) expect(Math.abs(offset - expected)).toBeLessThan(MAX_STRAY);
		for (const offset of await offsets(page, gpu, 8))
			expect(Math.abs(offset - expected), `offsets with every frame: ${everyFrame}`).toBeLessThan(
				MAX_KEPT_STRAY,
			);
	});

for (const gpu of ['webgpu', 'webgl2', 'compat'] as const)
	test(`a swaying caster's shadow trails it by a texel at most in a far cascade on ${gpu}`, async ({
		page,
	}, testInfo) => {
		// Two page loads, each waiting at most this environment's preset wait.
		test.setTimeout(2 * presetRunMs(testInfo));
		const read = (far: number, speed: string) =>
			offsets(
				page,
				gpu,
				far,
				`&sway=${speed}&reads=${swayReads(testInfo)}&gap=1`,
				presetRunMs(testInfo),
			);
		const expected = median(await read(1, 'unknown'));
		const strays = (found: number[]) =>
			Math.max(...found.map((offset) => Math.abs(offset - expected)));
		expect(strays(await read(8, '10')), 'a true speed').toBeLessThan(MAX_KEPT_STRAY);
	});

for (const gpu of ['webgpu', 'webgl2', 'compat'] as const)
	test(`a swaying caster's shadow strays farther when its material gives no speed on ${gpu}`, async ({
		page,
	}, testInfo) => {
		// Two page loads, each waiting at most this environment's preset wait.
		test.setTimeout(2 * presetRunMs(testInfo));
		const read = (far: number, speed: string) =>
			offsets(
				page,
				gpu,
				far,
				`&sway=${speed}&reads=${swayReads(testInfo)}&gap=1`,
				presetRunMs(testInfo),
			);
		const expected = median(await read(1, 'unknown'));
		const strays = (found: number[]) =>
			Math.max(...found.map((offset) => Math.abs(offset - expected)));
		expect(strays(await read(8, '0')), 'a speed of zero').toBeGreaterThan(MAX_KEPT_STRAY);
	});

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const preset of PRESETS[gpu])
		test(`a moving caster's shadow follows it at ${preset} with its own setting on ${gpu}`, async ({
			page,
		}, testInfo) => {
			// Two page loads, each waiting at most this environment's preset wait.
			test.setTimeout(2 * presetRunMs(testInfo));
			const switches = `&preset=${preset}&reads=${presetReads(testInfo)}&gap=1`;
			const expected = median(await offsets(page, gpu, 1, switches, presetRunMs(testInfo)));
			const kept = await offsets(page, gpu, 8, switches, presetRunMs(testInfo));
			for (const offset of kept)
				expect(Math.abs(offset - expected), `offsets at ${preset}: ${kept}`).toBeLessThan(
					MAX_KEPT_STRAY,
				);
		});
