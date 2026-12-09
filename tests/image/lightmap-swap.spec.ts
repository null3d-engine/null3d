// Light maps swapped in place on a loaded model's materials, on each GPU path. The page loads a
// venue of 152 seats, one material each, and gives every material that the file made a light map,
// then a light map brightness, then a second light map at a bake's scale, with `material.setMaps`
// (tests/pages/lightmap-swap.ts). Last it builds the same scene as a game did before `setMaps`: a
// new material per file material, from the values and maps that `prefab.materialValues` gives, with
// the second light map and the brightness. The test requires the in-place frame to match the new
// materials' frame within the frames' own noise, so the swap draws as a material created with the
// map, its bake scale and the brightness that the material had before the swap included. It
// requires the swaps to keep the count of materials in use, where the new materials add one per
// seat. Each light map must move the frame, so the match is not of two unlit frames. The page makes
// the model and the light maps in code, so the test keeps no image reference.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightmapSwapResult {
	tier: string;
	files?: number;
	made?: number;
	scale?: number;
	/**
	 * The materials in use: as loaded, after the first light map, the brightness and the second
	 * light map, and with the new materials.
	 */
	used: number[];
	freshShare: number;
	freshStep: number;
	againShare: number;
	againStep: number;
	lightShare: number;
	brightShare: number;
	swapShare: number;
	failures: string[];
	error?: string;
}

/** The seats of the venue, each with a material of its own. */
const SEATS = 152;
/** The largest step, in 8-bit values, by which two reads of one unchanged scene differ. */
const NOISE_STEP = 1;
/** The least share of the pixels that each light map must move. */
const LEAST_LIGHT_SHARE = 0.05;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS)
	test(`a light map swapped in place draws as a new material on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-swap.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightmapSwapResult>(page, 240_000);
		console.log(
			`LIGHTMAPSWAP ${result.tier}: materials in use ${result.used.join(' / ')}, light map moves ${(result.lightShare * 100).toFixed(1)}% of pixels, brightness ${(result.brightShare * 100).toFixed(1)}%, second map ${(result.swapShare * 100).toFixed(1)}%, in place from new materials ${(result.freshShare * 100).toFixed(3)}% (largest step ${result.freshStep}), read again ${(result.againShare * 100).toFixed(3)}% (largest step ${result.againStep})`,
		);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect(result.files).toBe(SEATS);
		expect(result.made).toBe(SEATS);
		expect(result.scale).toBe(0.5);
		const [loaded, lightA, bright, lightB, fresh] = result.used;
		// The swaps keep every material's place, and the new materials take one more per seat.
		expect(lightA).toBe(loaded);
		expect(bright).toBe(loaded);
		expect(lightB).toBe(loaded);
		expect(fresh).toBe((loaded as number) + SEATS);
		expect(result.lightShare).toBeGreaterThan(LEAST_LIGHT_SHARE);
		expect(result.brightShare).toBeGreaterThan(LEAST_LIGHT_SHARE);
		expect(result.swapShare).toBeGreaterThan(LEAST_LIGHT_SHARE);
		// Two reads of the same scene with nothing changed between them can differ by one step, the
		// frames' own noise. The in-place frame may differ from the new materials' by that step, and
		// no pixel by more.
		expect(result.freshShare).toBe(0);
		expect(result.freshStep).toBeLessThanOrEqual(NOISE_STEP);
	});
