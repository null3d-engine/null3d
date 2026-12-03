// Times the city scene's 120 textures against the first drawn frame with upload-only frames forced
// on and off. The page's setup awaits every map, so when the frame loop starts only the maps'
// uploads remain. The test prints the four times with a fixed prefix, which a CI log carries, and
// checks the relation that defines the feature: with the switch on, no frame draws until every map
// is on the GPU; with it off, the page still draws while maps upload.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the texture load-frames page reports. */
interface LoadFramesResult {
	ok: boolean;
	error?: string;
	tier: string;
	count: number;
	firstFrameMs: number;
	residentMs: number;
	engineMs: number;
	uploadMs: number;
	texturedAtFirstFrame: boolean;
}

/** How long a load may take on a slow machine: the city's 120 maps, and their first encoding. */
const LOAD_TIMEOUT_MS = 360_000;
/** The two loads' waits, and the page loads around them, with a minute to spare. */
const TEST_TIMEOUT_MS = 2 * LOAD_TIMEOUT_MS + 60_000;
/** The maps that the sample content's city list holds. */
const CITY_MAPS = 120;

test('upload-only frames make the first drawn frame complete', async ({ page }) => {
	test.setTimeout(TEST_TIMEOUT_MS);
	await page.setViewportSize({ width: 1280, height: 720 });
	for (const swing of ['on', 'off'] as const) {
		// Each switch starts a first visit: the derived cache is emptied and every texture address
		// carries a new query, so neither load inherits the other's caches.
		await page.goto(`texture-load-frames.html?files=city&load-frames=${swing}&clear&fresh`, {
			waitUntil: 'domcontentloaded',
			timeout: 120_000,
		});
		const result = await pageResult<LoadFramesResult>(page, LOAD_TIMEOUT_MS);
		expect(result.error).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(result.count).toBe(CITY_MAPS);
		expect(Number.isFinite(result.firstFrameMs)).toBe(true);
		expect(Number.isFinite(result.residentMs)).toBe(true);
		expect(Number.isFinite(result.engineMs)).toBe(true);
		expect(Number.isFinite(result.uploadMs)).toBe(true);
		// A CI job's log carries this line, with the GPU path and the times that the run measured.
		console.log(
			`upload-frames timing: load-frames=${swing} tier=${result.tier} count=${result.count} ` +
				`firstFrameMs=${Math.round(result.firstFrameMs)} ` +
				`residentMs=${Math.round(result.residentMs)} ` +
				`engineMs=${Math.round(result.engineMs)} ` +
				`uploadMs=${Math.round(result.uploadMs)}`,
		);
		if (swing === 'on') {
			// The engine draws no frame while maps upload, so the first drawn frame waits for all of them.
			expect(result.firstFrameMs).toBeGreaterThanOrEqual(result.residentMs);
		} else {
			// Without the switch the page still draws. Its first frame normally comes before residency,
			// but on a fast device it can legitimately come after, so only the switch-on case asserts the
			// defining relation; the printed figures carry the off case.
			expect(result.firstFrameMs).toBeGreaterThan(0);
			expect(result.residentMs).toBeGreaterThan(0);
		}
	}
});
