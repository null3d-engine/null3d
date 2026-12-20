// Losing the GPU. When it comes back, the engine starts a new device and carries on drawing without
// a failure, in every thread mode and on both GPU paths. When it never comes back, the engine gives
// up, stops drawing and tells the page with E1302.
import { expect, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';

interface LossResult {
	tier: string;
	code: string | null;
	framesAfter?: number;
	lostMidFrame?: boolean;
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
	error?: string;
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const mode of ENGINE_MODES) {
		test(`the engine draws on after a GPU loss on ${gpu}, ${mode.name}`, async ({ page }) => {
			await page.goto(`gpu-loss.html?gpu=${gpu}&simulate&${mode.query}`);
			// A lost device rebuilds every pipeline, which a software GPU can take more than half a
			// minute to do, so the wait leaves room for that.
			const result = await pageResult<LossResult>(page, 60_000);
			expect(result.error).toBeUndefined();
			expect(result.code).toBeNull();
			expect(result.framesAfter ?? 0).toBeGreaterThan(0);
		});
	}
}

/** How often each size stands in the steps of a picture. */
const countSizes = (steps: readonly string[]) => {
	const counts = new Map<string, number>();
	for (const size of steps) counts.set(size, (counts.get(size) ?? 0) + 1);
	return counts;
};

// The first picture on a new device must be a normal one. A picture over the whole canvas takes a slow
// phone's GPU for far longer than the asked size, and a picture that leaves a step out looks wrong.
const WHOLE = '320x180';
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
					`gpu-loss.html?gpu=${gpu}&simulate&steps&threads=off${wayQuery}${scaleQuery}`,
				);
				const result = await pageResult<LossResult>(page, 60_000);
				expect(result.error).toBeUndefined();
				expect(result.code).toBeNull();
				// No frame while the page is cached shows that the engine had given its GPU back.
				expect(result.cachedFrames).toBe(wayQuery === '' ? null : 0);
				expect(result.pictures).toHaveLength(2);
				const [old, renewed] = result.pictures ?? [];
				const normal = countSizes(old?.last ?? []);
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
}

for (const query of ['threads=off', 'render=main']) {
	test(`a WebGL2 context that never comes back reaches onFailure, ${query}`, async ({ page }) => {
		await page.goto(`gpu-loss.html?gpu=webgl2&${query}`);
		const result = await pageResult<LossResult>(page, 30_000);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe('webgl2');
		expect(result.code).toBe('E1302');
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
		const result = await pageResult<MapResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsMap(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});

	test(`a page in the back/forward cache gives its GPU back and draws its map again on ${gpu}`, async ({
		page,
	}) => {
		await page.goto(`map-loss.html?gpu=${gpu}&copies=on&cache`);
		const result = await pageResult<MapResult>(page, 60_000);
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
		const result = await pageResult<MapResult>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.code).toBeNull();
		expect(showsMap(result.before), `before ${result.before.join(', ')}`).toBe(true);
		expect(showsColorAlone(result.after), `after ${result.after.join(', ')}`).toBe(true);
	});
}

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
});
