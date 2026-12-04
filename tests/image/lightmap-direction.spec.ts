// A light map whose direction lies in its own texture's second mip level bends the baked light
// with a normal map, on each GPU path. The page loads a split light map through the engine and
// reads three frames through the engine (tests/pages/lightmap-direction.ts): a plain material, the
// material that names the light map's own texture as `lightMapDirection`, and a material that names
// the radiance as a distinct direction texture. The test requires the directional frame to differ
// from both. So the direction texture is the light map's own handle at the level size, the level-1
// branch moves the picture, and the picture is not the radiance read as a direction. It keeps no
// image reference, because the page makes the light map in code. A dropped level is the texture
// budget's concern, which its Rust test covers. The page also draws the same 8-bit map at a bake's
// scale of 0.261 beside the map at scale 1 with an intensity of 0.261. The scaled map keeps its
// 8-bit sRGB texture, and the two frames must match pixel for pixel. Both must differ from the map
// at scale 1 and intensity 1, so the match shows the scale applied. The scaled radiance must also
// draw within rounding of the same light stored as scaled half floats. A 4096 x 4096 map at that
// scale, with its direction in the second level, must take 80 MiB: 64 for the radiance and 16 for
// the direction.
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
	scale?: number;
	scaledFormat?: string;
	scaledBytes?: number;
	scaledMean: number;
	scaledMax: number;
	scaledLit: number;
	unscaledShare: number;
	unscaledMean: number;
	halfMean: number;
	halfMax: number;
	largeBytes?: number;
	failures: string[];
	error?: string;
}

/**
 * The least share that the direction must move the frame from plain, and that the level-1 frame
 * must differ from the radiance read as a direction.
 */
const LEAST_DIRECTION_SHARE = 0.02;
/**
 * The most that the scaled 8-bit radiance may differ from the same light in scaled half floats, in
 * 8-bit steps: the mean over every channel, and the largest step. The two hold the same light to
 * within half-float rounding.
 */
const MOST_HALF_MEAN = 0.5;
const MOST_HALF_STEP = 2;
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
		// The scaled map keeps the file's 8-bit bytes, so its 64 x 64 texture and 32 x 32 direction
		// take four bytes a texel.
		expect(result.scale).toBe(0.261);
		expect(result.scaledFormat).toBe('rgba8unorm srgb');
		expect(result.scaledBytes).toBe((64 * 64 + 32 * 32) * 4);
		// The scale in the material's row draws the same frame as the same intensity given by hand,
		// and the frame is lit, so the comparison is not of two black frames.
		expect(result.scaledLit).toBeGreaterThan(0.3);
		// The scale darkens the picture: the map at scale 1 and intensity 1 draws another frame, so
		// a difference of 0 from the reference shows the scale applied, not ignored.
		expect(result.unscaledShare).toBeGreaterThan(0.3);
		expect(result.unscaledMean).toBeGreaterThan(MOST_HALF_STEP);
		expect(result.scaledMean).toBe(0);
		expect(result.scaledMax).toBe(0);
		expect(result.halfMean).toBeLessThan(MOST_HALF_MEAN);
		expect(result.halfMax).toBeLessThanOrEqual(MOST_HALF_STEP);
		expect(result.largeBytes).toBe(80 * 1024 * 1024);
		console.log(
			`LIGHTMAPDIRECTION ${result.tier}: direction ${(result.directionShare * 100).toFixed(2)}%, radiance-as-direction from directional ${(result.wrongShare * 100).toFixed(2)}%, from plain ${(result.wrongPlainShare * 100).toFixed(2)}%, return ${(result.returnShare * 100).toFixed(2)}%, scale 0.261 from intensity 0.261 mean ${result.scaledMean.toFixed(4)} max ${result.scaledMax} (lit ${(result.scaledLit * 100).toFixed(1)}%), from scale 1 at intensity 1 ${(result.unscaledShare * 100).toFixed(1)}% of pixels, mean ${result.unscaledMean.toFixed(2)}, from scaled half floats mean ${result.halfMean.toFixed(4)} max ${result.halfMax}, 4096 map ${(result.largeBytes ?? 0) / 1024 / 1024} MiB`,
		);
	});
