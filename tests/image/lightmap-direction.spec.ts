// A light map whose direction lies in its own texture's second mip level bends the baked light
// with a normal map, on each GPU path. The page loads a split light map through the engine and
// draws the same quads with a plain material and then with the directional one, and reads both
// frames back through the engine (tests/pages/lightmap-direction.ts). The test requires the
// direction to move the picture and the plain material to return to it, so a direction that never
// reached the shader, or a level that the texture store dropped, fails here. It keeps no image
// reference, because the page makes the light map in code.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightmapDirectionResult {
	tier: string;
	pixels: number;
	sameTexture?: boolean;
	directionBytes?: number;
	directionShare: number;
	returnShare: number;
	failures: string[];
	error?: string;
}

/** The share of the frame that the direction must move, so a dropped direction fails the test. */
const LEAST_DIRECTION_SHARE = 0.02;
/** The most that the plain material may move when it comes back: rounding alone. */
const MOST_RETURN_SHARE = 0.005;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS)
	test(`a light map's second level weights its light on ${tier}`, async ({ page }) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-direction.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightmapDirectionResult>(page, 100_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		// The direction shares the radiance's texture, and holds the 32 x 32 level of a 64 x 64 map.
		expect(result.sameTexture).toBe(true);
		expect(result.directionBytes).toBe(32 * 32 * 3);
		expect(result.directionShare).toBeGreaterThan(LEAST_DIRECTION_SHARE);
		expect(result.returnShare).toBeLessThan(MOST_RETURN_SHARE);
	});
