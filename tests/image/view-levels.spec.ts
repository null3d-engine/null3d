// A mirror picks its levels of detail in its own pixels, on the three GPU paths. The test page counts
// the triangles that the frames draw without a mirror floor, and with it at each scale of the live
// setting (tests/pages/sketches/view-levels-sketch.ts). A mirror at the render size draws the levels
// that the camera draws. Each smaller mirror draws fewer triangles, both of meshes with levels and
// of crowns that thin their leaf cards.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	tier: string;
	levels: number;
	/** The triangles of a frame by the mirror's scale, with 0 for no mirror. */
	triangles: Record<string, number>;
}

const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
];

for (const { path, tier } of PATHS)
	for (const meshes of ['grids', 'cards'])
		test(`a smaller mirror of ${meshes} draws fewer triangles on ${path}`, async ({ page }) => {
			test.setTimeout(240_000);
			await page.goto(`view-levels.html?gpu=${path}&case=${meshes}`);
			const { error, triangles, ...result } = await pageResult<Result>(page, 200_000);
			expect(error).toBeUndefined();
			test.skip(result.tier !== tier, `this browser has no ${path}`);
			expect(result.levels).toBeGreaterThanOrEqual(2);
			const alone = triangles['0'] as number;
			const [whole, half, quarter] = ['1', '0.5', '0.25'].map(
				(scale) => (triangles[scale] as number) - alone,
			) as [number, number, number];
			console.log(`${path}, ${meshes}: ${alone} alone, mirrors ${whole}, ${half}, ${quarter}`);
			// The camera also draws the floor and the last pass, which the mirror leaves out.
			expect(alone - whole).toBeGreaterThan(0);
			expect(alone - whole).toBeLessThan(10);
			expect(half).toBeLessThan(0.95 * whole);
			expect(quarter).toBeLessThan(0.95 * half);
		});
