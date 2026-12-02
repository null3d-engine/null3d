// A light map whose direction lies in its own texture's second mip level bends the baked light
// with a normal map, on each GPU path. The page loads a split light map through the engine and
// reads three frames through the engine (tests/pages/lightmap-direction.ts): a plain material, the
// material that names the light map's own texture as `lightMapDirection`, and a material that names
// the radiance as a distinct direction texture. The test requires the directional frame to differ
// from both. So the direction texture is the light map's own handle at the level size, the level-1
// branch moves the picture, and the picture is not the radiance read as a direction. It keeps no
// image reference, because the page makes the light map in code. A dropped level is the texture
// budget's concern, which its Rust test covers.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightmapDirectionResult {
	tier: string;
	pixels: number;
	sameTexture?: boolean;
	directionBytes?: number;
	directionShare: number;
	wrongShare: number;
	wrongPlainShare: number;
	returnShare: number;
	failures: string[];
	error?: string;
}

/**
 * The least share that the direction must move the frame from plain, and that the level-1 frame
 * must differ from the radiance read as a direction.
 */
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
		// The directional frame must differ from the radiance drawn as a direction, so the mip path
		// reads level 1 and not level 0. The radiance must also move the picture from plain, so the
		// wrong material really samples it rather than dropping it.
		expect(result.wrongShare).toBeGreaterThan(LEAST_DIRECTION_SHARE);
		expect(result.wrongPlainShare).toBeGreaterThan(LEAST_DIRECTION_SHARE);
		expect(result.returnShare).toBeLessThan(MOST_RETURN_SHARE);
		console.log(
			`LIGHTMAPDIRECTION ${result.tier}: direction ${(result.directionShare * 100).toFixed(2)}%, radiance-as-direction from directional ${(result.wrongShare * 100).toFixed(2)}%, from plain ${(result.wrongPlainShare * 100).toFixed(2)}%, return ${(result.returnShare * 100).toFixed(2)}%`,
		);
	});
