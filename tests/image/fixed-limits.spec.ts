// The preset's fixed limits reach the canvas and the engine core from the page's start and from a
// change during play, and `engine.measure` gives each cost beside its limit. The unit tests check
// each part alone. This spec checks the engine that joins them: the page's canvas takes the limits
// before the sketch runs, the sketch's later limits come back to the page, and the asked pixels are
// the page's own. A development build says once that the pixel limit cut the canvas. A limit rises only
// through the page's `raiseLimits`, at the start and during play.
import { expect, test } from '@playwright/test';
import type { LimitStats } from '../../packages/engine/src/page/frame-stats.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const MIB = 1024 * 1024;
/** The canvas of the page: 640 x 400 CSS pixels at a pixel ratio of 1. */
const WHOLE = 640 * 400;
/** How long the page may take: a start and three waits for the engine to act on a limit. */
const PAGE_MS = 200_000;

interface Result {
	error?: string;
	atStart: number;
	start: LimitStats;
	after: number;
	later: LimitStats;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`limits hold the canvas and the meshes from the start and after a change on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS + 40_000);
		const warnings: string[] = [];
		page.on('console', (message) => {
			if (message.type() === 'warning') warnings.push(message.text());
		});
		await page.goto(`fixed-limits.html?gpu=${gpu}`);
		const result = await pageResult<Result>(page, PAGE_MS);
		expect(result.error).toBeUndefined();
		const { atStart, start, after, later } = result;
		// The first canvas of the page is within the limit already, and nearly fills it.
		expect(atStart).toBeLessThanOrEqual(100_000);
		expect(atStart).toBeGreaterThan(98_000);
		expect(start.pixels).toEqual({ used: atStart, asked: WHOLE, limit: 100_000, cut: true });
		expect(start.geometry).toMatchObject({ limit: 24 * MIB, cut: true });
		expect(start.geometry.asked).toBeGreaterThan(24 * MIB);
		expect(start.geometry.used).toBeLessThanOrEqual(24 * MIB);
		// What stays passes the later limit, so that limit must drop another level.
		expect(start.geometry.used).toBeGreaterThan(16 * MIB);
		// The sketch's lower limits reach the canvas of the page and the core.
		expect(after).toBeLessThanOrEqual(70_000);
		expect(after).toBeGreaterThan(68_000);
		expect(later.pixels).toEqual({ used: after, asked: WHOLE, limit: 70_000, cut: true });
		expect(later.geometry).toMatchObject({ limit: 16 * MIB, cut: true });
		expect(later.geometry.used).toBeLessThanOrEqual(16 * MIB);
		expect(later.geometry.used).toBeLessThan(start.geometry.used);
		// The second cut of the canvas gives no second warning.
		const about = (setting: string) =>
			warnings.filter((text) => text.includes(`the quality setting ${setting}:`)).length;
		expect(about('maxPixels')).toBe(1);
		// The page's option set that limit, not the preset, so a heavier preset would not help.
		const canvas = warnings.find((text) => text.includes('the quality setting maxPixels:'));
		expect(canvas).toContain("The page's own maxPixels sets it");
	});

test('only raiseLimits raises a limit, at the start and during play', async ({ page }) => {
	test.setTimeout(PAGE_MS + 40_000);
	const warnings: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'warning') warnings.push(message.text());
	});
	await page.goto('fixed-limits.html?gpu=webgpu&limits=raised');
	const { error, atStart, start, after, later } = await pageResult<Result>(page, PAGE_MS);
	expect(error).toBeUndefined();
	expect([atStart, after]).toEqual([WHOLE, WHOLE]);
	// The page's own option asks for more meshes than the raised limit, which holds.
	expect(start.pixels).toEqual({ used: WHOLE, asked: WHOLE, limit: 5_000_000, cut: false });
	expect(start.geometry).toMatchObject({ limit: 200 * MIB, cut: false });
	// The next raise leaves the pixels at Low's own limit, though the sketch asked for 9,000,000.
	expect(later.pixels).toEqual({ used: WHOLE, asked: WHOLE, limit: 2560 * 1440, cut: false });
	expect(later.geometry).toMatchObject({ limit: 300 * MIB, cut: false });
	const raises = warnings.filter((text) => text.includes('raises fixed limits'));
	expect(raises).toHaveLength(1);
	expect(raises[0]).toContain('maxPixels to 5,000,000, geometryMemoryMiB to 200');
});

test.describe('on a tablet with 4 GB', () => {
	test.use({
		viewport: { width: 834, height: 1194 },
		contextOptions: { screen: { width: 834, height: 1194 } },
		deviceScaleFactor: 2,
		isMobile: true,
		hasTouch: true,
	});

	test('the first canvas at Low has one device pixel for each CSS pixel', async ({ page }) => {
		test.setTimeout(PAGE_MS);
		await page.addInitScript(() => {
			Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => 4 });
		});
		await page.goto('fixed-limits.html?gpu=webgpu&limits=preset');
		const result = await pageResult<Result>(page, PAGE_MS - 30_000);
		expect(result.error).toBeUndefined();
		expect(result.atStart).toBe(WHOLE);
	});
});
