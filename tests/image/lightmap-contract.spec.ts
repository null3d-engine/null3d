// A white diffuse quad under one point light draws the same picture from a light map that holds the
// light's own radiance at the material's documented intensity, on each GPU path. The page builds
// the map from the light's values and reads three frames through the engine
// (tests/pages/lightmap-contract.ts): the live light, the map at an intensity of pi, and the same
// map at an intensity of 1. The first pair must match within the tolerance below, which is the
// contract that a Cycles bake meets once its scale is in the file. The third frame must be much
// darker, so the match is not of two frames that ignore the map. The page keeps no image reference,
// because the map is made in code.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightMapContractResult {
	tier: string;
	pixels: number;
	mean: number;
	max: number;
	share: number;
	litShare: number;
	lowMean: number;
	lowShare: number;
	failures: string[];
	error?: string;
}

/** The most that the map's frame may differ from the live light's, in 8-bit channel steps. */
const MOST_MEAN = 2;
/** The most of the frame's pixels that the map may move, at the change threshold of 4 steps. */
const MOST_SHARE = 0.03;
/** The least of the frame that the live light lights, so the comparison is not of black frames. */
const LEAST_LIT_SHARE = 0.05;
/** The least that the map at an intensity of 1 must darken the frame, against the live light. */
const LEAST_DARK_MEAN = 8;
const LEAST_DARK_SHARE = 0.05;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS)
	test(`a light map draws the live light on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-contract.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightMapContractResult>(page, 240_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect(result.litShare).toBeGreaterThan(LEAST_LIT_SHARE);
		expect(result.mean).toBeLessThanOrEqual(MOST_MEAN);
		expect(result.share).toBeLessThanOrEqual(MOST_SHARE);
		// An intensity of 1 is pi times darker, so the map must not match the live light there.
		expect(result.lowMean).toBeGreaterThan(LEAST_DARK_MEAN);
		expect(result.lowShare).toBeGreaterThan(LEAST_DARK_SHARE);
		console.log(
			`LIGHTMAPCONTRACT ${result.tier}: map from live mean ${result.mean.toFixed(3)} steps, max ${result.max}, ${(result.share * 100).toFixed(2)}% of pixels (lit ${(result.litShare * 100).toFixed(1)}%); at intensity 1 mean ${result.lowMean.toFixed(2)}, ${(result.lowShare * 100).toFixed(1)}%`,
		);
	});
