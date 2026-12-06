// The development-only light map inspector reads a light map's payloads as a bake wrote them,
// draws the radiance and the direction vectors, and reports the counts that find a stale or
// missing direction. The page (tests/pages/lightmap-inspector.ts) is in tests/pages, so no
// production engine bundle carries it. This test loads a deliberately bad direction payload, whose
// texels point down and include zero-length ones, and a direction file shorter than its metadata
// declares, and checks the counts, the fault marks and the development warning.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the inspector publishes. */
interface InspectorResult {
	radiance: { width: number; height: number; encoding: string; bytes: number };
	direction?: { width: number; height: number; bytes: number; declaredBytes: number };
	texels: number;
	zero: number;
	zeroShare: number;
	down: number;
	downShare: number;
	badCells: number;
	warnings: string[];
	error?: string;
}

test('the inspector reports a direction payload that points down and has zero texels', async ({
	page,
}) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/bad-direction.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.radiance).toMatchObject({ width: 8, height: 8, encoding: 'rgb8', bytes: 192 });
	expect(result.direction).toMatchObject({ width: 8, height: 8, bytes: 192, declaredBytes: 192 });
	// The fixture has four zero texels, four up, four along +X and the rest down.
	expect([result.texels, result.zero, result.down]).toEqual([64, 4, 52]);
	expect(result.zeroShare).toBeCloseTo(4 / 64, 10);
	expect(result.downShare).toBeCloseTo(52 / 64, 10);
	// Each zero and each down texel is marked on the canvas.
	expect(result.badCells).toBe(56);
	// The reader's development warning names the zero-length texels.
	expect(result.warnings.some((line) => line.includes('4 of 64 texels of zero length'))).toBe(true);
});

test('the inspector reports a direction file that does not match its declared size', async ({
	page,
}) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/bad-size.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	// The existing contract refuses the mismatch in every build, so the inspector shows E1434's
	// message rather than a warning.
	expect(result.error).toContain('holds 96 bytes');
	expect(result.error).toContain('8 x 8 texels');
});

test('the inspector reports no fault for a healthy map', async ({ page }) => {
	await page.goto('lightmap-inspector.html?map=./assets/light/light-map.json');
	const result = await pageResult<InspectorResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	expect(result.direction).toMatchObject({ width: 1, height: 1, bytes: 3, declaredBytes: 3 });
	expect([result.zero, result.down, result.badCells]).toEqual([0, 0, 0]);
	expect(result.warnings).toEqual([]);
});
