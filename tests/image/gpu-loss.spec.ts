// Losing the GPU. When it comes back, the engine starts a new device and carries on drawing without
// a failure, in every thread mode and on both GPU paths. When it never comes back, the engine gives
// up, stops drawing and tells the page with E1302.
import { expect, test } from '@playwright/test';
import type { GpuLoss } from '../../packages/engine/src/shared/gpu-state.ts';
import { modeCells, SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

test.describe.configure({ mode: 'parallel' });

interface LossResult {
	tier: string;
	code: string | null;
	/** Why the engine ended, as its E1302 says. */
	gpu?: Partial<GpuLoss>;
	framesAfter?: number;
	lostMidFrame?: boolean;
	/** What the page heard, in order: the GPU's changes, the failure's code and the stop. */
	heard: string[];
	/** True when the device that replaced the lost one was lost with its first frame. */
	lostFirst?: boolean;
	/** The GPU's changes that the sketch heard, with its updates and the render scale by then. */
	sketchHeard: { state: string; updates: number; scale: number }[];
	/** The errors of the sketch's own handler, which throws at each change. */
	sketchErrors: string[];
	/** The frames drawn while the page sat in the back/forward cache, or null without it. */
	cachedFrames?: number | null;
	/** The pictures of each device, with the size of each step of its first and its newest one. */
	pictures?: { drawn: number; first: string[]; last: string[] }[];
	error?: string;
}

interface MapResult {
	tier: string;
	code: string | null;
	copies: string | null;
	/** The middle pixel before and after the loss, as four bytes. */
	before: number[];
	after: number[];
	/** The frames drawn while the page sat in the back/forward cache, for `?cache`. */
	cachedFrames: number | null;
	/** What the sketch's error handler heard. */
	sketchErrors: string[];
	error?: string;
}

/** Checks that the page and the sketch each heard one loss and the comeback, past a faulty handler. */
function expectLostAndReady(result: LossResult): void {
	expect(result.heard).toEqual(['lost', 'ready']);
	expect(result.sketchHeard.map(({ state }) => state)).toEqual(['lost', 'ready']);
	expect(result.sketchErrors).toHaveLength(2);
}

/** Checks the reason of an engine that got no new device: one loss says nothing about the scene. */
function expectFirstLoss(result: LossResult): void {
	const { milliseconds = 0, renderScale = 0, ...gpu } = result.gpu ?? {};
	expect(gpu).toEqual({ cause: 'lost', losses: 1, preset: expect.any(String) });
	expect(renderScale).toBeGreaterThan(0.34);
	expect(milliseconds).toBeGreaterThanOrEqual(0);
}

for (const { gpu, mode } of modeCells({ everyPair: true, compat: false })) {
	test(`the engine draws on after a GPU loss on ${gpu}, ${mode.name}`, async ({ page }) => {
		await page.goto(`gpu-loss.html?gpu=${gpu}&simulate&${mode.query}`);
		// A lost device rebuilds every pipeline, which a software GPU can take more than half a
		// minute to do, so the wait leaves room for that.
		const result = await pageResult<LossResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(result.framesAfter ?? 0).toBeGreaterThan(0);
		expectLostAndReady(result);
	});
}

// A WebGL2 context that comes back is the same object with none of its old programs, so what makes
// the sky's and the probe's maps must build its programs again. A new WebGPU device is a new object.
test('a scene in the light of the sky and a probe draws on after a GPU loss on webgl2', async ({
	page,
}) => {
	await page.goto('gpu-loss.html?gpu=webgl2&simulate&sky');
	// The lost device's pipelines build again here too, as in the test before.
	const result = await pageResult<LossResult>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(result.code).toBeNull();
	expect(result.framesAfter ?? 0).toBeGreaterThan(0);
	expectLostAndReady(result);
});

test('a GPU lost with its first frame is never called ready, and the lowest level losing its first frame too ends the engine', async ({
	page,
}) => {
	await page.goto('gpu-loss.html?gpu=webgpu&threads=off&simulate&lose-first');
	const result = await pageResult<LossResult>(page, 60_000);
	expect(result.error).toBeUndefined();
	expect(result.tier).toBe('webgpu');
	expect(result.lostFirst).toBe(true);
	// A loss in the first minute takes the lowest level (plan row 3), so the device that replaces
	// the lost one starts there. That device got a frame and never finished one, and it started at
	// the lowest level because of a loss, so the engine ends (plan row 4). Nobody ever hears
	// `ready`, and short work gives the cause `lost`. A renderer lost again before `ready` says
	// nothing, so the handlers hear no second `lost` (D-485).
	expect(result.code).toBe('E1302');
	expect(result.heard).toEqual(['lost', 'E1302', 'stop']);
	expect(result.sketchHeard.map(({ state }) => state)).toEqual(['lost']);
	expect(result.sketchErrors).toHaveLength(1);
	const scales = result.sketchHeard.map(({ scale }) => scale);
	expect(scales[0]).toBe(1);
	expect(result.gpu?.cause).toBe('lost');
	expect(result.gpu?.losses).toBe(2);
	expect(result.gpu?.renderScale, scales.join(' ')).toBeLessThan(0.34);
	expect(result.gpu?.milliseconds).toBeGreaterThanOrEqual(0);
});

test('a WebGPU device that nothing replaces ends the engine with E1302', async ({ page }) => {
	await page.goto('gpu-loss.html?gpu=webgpu&threads=off&no-device');
	const result = await pageResult<LossResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.tier).toBe('webgpu');
	expect(result.code).toBe('E1302');
	expect(result.heard).toEqual(['lost', 'E1302', 'stop']);
	expect(result.sketchHeard.map(({ state }) => state)).toEqual(['lost']);
	expectFirstLoss(result);
});

/** How often each size stands in the steps of a picture. */
const countSizes = (steps: readonly string[]) => {
	const counts = new Map<string, number>();
	for (const size of steps) counts.set(size, (counts.get(size) ?? 0) + 1);
	return counts;
};

// The first picture on a new device must be a normal one. A picture over the whole canvas takes a slow
// phone's GPU for far longer than the asked size, and a picture that leaves a step out looks wrong.
// The engine starts at its lowest quality tier after a loss in the first minute, which ?tier=off keeps
// away here, so both pictures take the same steps. ?occlusion=off keeps occlusion culling away too:
// it adds a depth step, which the engine drops where it hides nothing and tries again now and then.
const WHOLE = '320x180';
/**
 * The grid in which the engine measures the bounce light (`MEASURE_GRID` in the renderer's
 * `bounce.rs`). One frame in many draws it, and nobody sees it, so a normal picture may hold this
 * step while the first picture of a new device has none.
 */
const BOUNCE_MEASURE = '64x4';
for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const [way, wayQuery] of [
		['a GPU loss', ''],
		['the back/forward cache', '&cache'],
	] as const) {
		for (const [size, scaleQuery, scene] of [
			['half the size', '&scale=0.5', '160x90'],
			['the whole size', '', WHOLE],
		] as const) {
			test(`the first picture after ${way} is a normal one at ${size} on ${gpu}`, async ({
				page,
			}) => {
				await page.goto(
					`gpu-loss.html?gpu=${gpu}&simulate&steps&threads=off&tier=off&occlusion=off${wayQuery}${scaleQuery}`,
				);
				const result = await pageResult<LossResult>(page, 60_000);
				expect(result.error).toBeUndefined();
				expect(result.code).toBeNull();
				// No frame while the page is cached shows that the engine had given its GPU back.
				expect(result.cachedFrames).toBe(wayQuery === '' ? null : 0);
				expect(result.pictures).toHaveLength(2);
				const [old, renewed] = result.pictures ?? [];
				const normal = countSizes((old?.last ?? []).filter((step) => step !== BOUNCE_MEASURE));
				const first = countSizes(renewed?.first ?? []);
				const shown = `normal: ${old?.last.join(' ')}; first: ${renewed?.first.join(' ')}`;
				console.log(`${gpu}, ${way}, ${size}: ${shown}`);
				// The scene's own step and bloom's smaller ones.
				expect(normal.get(scene) ?? 0, shown).toBeGreaterThan(0);
				expect(normal.size, shown).toBeGreaterThan(3);
				for (const [step, count] of normal)
					expect(first.get(step) ?? 0, `${step} in ${shown}`).toBeGreaterThanOrEqual(count);
				expect(first.get(WHOLE), shown).toBe(normal.get(WHOLE));
			});
		}
	}

	test(`the first picture after a GPU loss is at the lowest quality tier on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`gpu-loss.html?gpu=${gpu}&simulate&steps&threads=off`);
		const result = await pageResult<LossResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(result.pictures).toHaveLength(2);
		const [old, renewed] = result.pictures ?? [];
		const whole = (steps: readonly string[] = []) => countSizes(steps).get(WHOLE) ?? 0;
		const shown = `normal: ${old?.last.join(' ')}; first: ${renewed?.first.join(' ')}`;
		console.log(`${gpu}, the lowest tier: ${shown}`);
		// The lowest tier takes the render scale to a third, so the scene's first step of the new
		// device fills a third of the canvas, where the old device's filled the whole canvas. The
		// later steps follow the scene that the frame draws. The mip levels of the canvas-size copy
		// that WebGPU makes in every picture keep their sizes whatever the render scale, so they
		// are not read here.
		expect(whole(renewed?.first), shown).toBeLessThan(whole(old?.last));
		const first = renewed?.first ?? [];
		const width = (step: string | undefined) => Number.parseFloat(step ?? '') / 320;
		expect(width(old?.last?.[0]), shown).toBeGreaterThan(0.99);
		expect(width(first[0]), shown).toBeGreaterThan(0.3);
		expect(width(first[0]), shown).toBeLessThan(0.34);
	});
}

for (const query of ['threads=off', 'render=main']) {
	test(`a WebGL2 context that never comes back reaches onFailure, ${query}`, async ({ page }) => {
		await page.goto(`gpu-loss.html?gpu=webgl2&${query}`);
		const result = await pageResult<LossResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe('webgl2');
		expect(result.code).toBe('E1302');
		expect(result.heard).toEqual(['lost', 'E1302', 'stop']);
		expect(result.sketchHeard.map(({ state }) => state)).toEqual(['lost']);
		expectFirstLoss(result);
	});
}

// A map after a loss. The page's whole canvas is one image texture, magenta, and its material's
// color is white, so a middle pixel whose green channel sits well below its red and blue shows the
// map, and three equal channels show the color alone.
const showsMap = (pixel: readonly number[]) =>
	(pixel[1] as number) + 40 < (pixel[0] as number) &&
	(pixel[1] as number) + 40 < (pixel[2] as number);

/**
 * True for the material's own color alone, with no map: three channels within a few steps of each
 * other, and bright enough that the engine drew the surface rather than a black frame. The tone
 * curve gives the material's white a bright grey, so the check reads that, not the exact white. The
 * map's magenta has no green and a stopped engine's frame has no brightness, so neither passes.
 */
const showsColorAlone = (pixel: readonly number[]) => {
	const [red, green, blue] = pixel as [number, number, number];
	const spread = Math.max(red, green, blue) - Math.min(red, green, blue);
	return spread <= 8 && Math.min(red, green, blue) >= 100;
};

// With keepTextureCopies the engine keeps the image's copy and the map comes back. Without it the
// image is freed after its upload, and the engine draws on with the material's own color alone.
for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a kept copy brings a map back after a GPU loss on ${gpu}`, async ({ page }) => {
		await page.goto(`map-loss.html?gpu=${gpu}&copies=on`);
		const result = await pageResult<MapResult>(page, 120_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});

	test(`a page in the back/forward cache gives its GPU back and draws its map again on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`map-loss.html?gpu=${gpu}&copies=on&cache`);
		const result = await pageResult<MapResult>(page, 120_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(result.cachedFrames).toBe(0);
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});

	test(`a freed copy leaves a texture without its map after a GPU loss on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`map-loss.html?gpu=${gpu}&copies=off`);
		const result = await pageResult<MapResult>(page, 120_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsColorAlone(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});
}

/** A magenta picture, 64 texels on each side. */
const MAGENTA_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAATElEQVR42u3PMQkAAAwDsPo33UnoPQjEQNL0tQgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgILAdBp+HSRtACMAAAAABJRU5ErkJggg==',
	'base64',
);
/** How long the file takes after the second loss, in milliseconds. */
const LATE_MS = 500;

// A map from a file needs no copy, because the engine loads the file again. So does every
// other picture that comes from a file, and a map from data asks its own function for the data.
const PATHS = [
	['webgpu', 'webgpu'],
	['compat', 'webgpu-compat'],
	['webgl2', 'webgl2'],
] as const;
const FROM = [
	'file',
	'progressive',
	'light',
	'environment',
	'cube',
	'table',
	'probes',
	'numbers',
	'stars',
	'data',
] as const;
// A software GPU draws no live star map before a loss, as the skip removed in D-523 noted. The
// star map's remake from its data is checked by the star-map tests and the unit test of
// `assets.starMapFromData` in `assets.test.ts` without a GPU.
for (const from of FROM)
	for (const [gpu, tier] of SOFTWARE_GPU && from === 'stars' ? [] : PATHS)
		test(`a map loads again without a copy after a GPU loss on ${tier}, ${from}`, async ({
			page,
		}) => {
			test.setTimeout(120_000);
			await page.goto(`map-loss.html?gpu=${gpu}&copies=off&from=${from}`);
			const result = await pageResult<MapResult>(page, 120_000);
			expect(result.error).toBeUndefined();
			expect(result.code).toBeNull();
			expect(result.tier).toBe(tier);
			expect(result.sketchErrors).toEqual([]);
			expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
			expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
		});

// The second loss takes the texture that the first load again was to fill. That load then ends in an
// error, which must not stop the one that the second loss starts.
for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`a map comes back when the GPU is lost again before its file arrives on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const answers: (() => void)[] = [];
		await routeUntilEnded(page, '**/late-map.png', async (route) => {
			answers.push(() => undefined);
			const request = answers.length;
			// The first load again gets its file once the second one asks, and the second a moment later.
			if (request === 2)
				await new Promise<void>((answer) => {
					answers[1] = answer;
				});
			if (request === 3) {
				answers[1]?.();
				await new Promise((later) => setTimeout(later, LATE_MS));
			}
			await route.fulfill({ body: MAGENTA_PNG, contentType: 'image/png' });
		});
		await page.goto(`map-loss.html?gpu=${gpu}&copies=off&from=file&file=/late-map.png&twice`);
		const result = await pageResult<MapResult>(page, 120_000);
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(answers).toHaveLength(3);
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});

// A server can fail for a moment. The engine asks again after a wait, and the texture gets its map.
for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a map comes back when the first load of its file after a GPU loss fails on ${gpu}`, async ({
		page,
	}) => {
		let requests = 0;
		await routeUntilEnded(page, '**/failing-map.png', async (route) => {
			requests++;
			if (requests === 2) await route.fulfill({ status: 503 });
			else await route.fulfill({ body: MAGENTA_PNG, contentType: 'image/png' });
		});
		// The file's name stands before the last option, so the route does not match the page's address.
		await page.goto(`map-loss.html?gpu=${gpu}&file=/failing-map.png&from=file&copies=off`);
		const result = await pageResult<MapResult>(page, 120_000);
		endRoutes(page);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(requests).toBe(3);
		expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});

test('data of another size after a GPU loss reports E1208, and the engine draws on', async ({
	page,
}) => {
	await page.goto('map-loss.html?gpu=webgpu&copies=off&from=wrong');
	const result = await pageResult<MapResult>(page, 120_000);
	expect(result.error).toBeUndefined();
	expect(result.code).toBeNull();
	expect(result.sketchErrors).toHaveLength(1);
	expect(result.sketchErrors[0]).toContain('E1208');
	expect(result.sketchErrors[0]).toContain('remake');
	expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
	expect(showsColorAlone(result.after), `after ${result.after.join(', ')}`).toBe(true);
});

test('the engine draws on after a WebGL2 context loss in the middle of a frame', async ({
	page,
}) => {
	await page.goto('gpu-loss.html?gpu=webgl2&render=main&mid-frame');
	const result = await pageResult<LossResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.tier).toBe('webgl2');
	expect(result.lostMidFrame).toBe(true);
	expect(result.code).toBeNull();
	expect(result.framesAfter ?? 0).toBeGreaterThan(0);
	expectLostAndReady(result);
});
