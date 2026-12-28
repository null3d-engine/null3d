// A white diffuse quad under one point light draws the same picture from a light map that holds the
// light's own radiance at the material's documented intensity, on each GPU path. The page builds
// the map from the light's values and reads three frames through the engine
// (tests/pages/lightmap-contract.ts): the live light, the map at an intensity of pi, and the same
// map at an intensity of 1. The first pair must match within the tolerance below, which is the
// contract that a Cycles bake meets once its scale is in the file. The third frame must be much
// darker, so the match is not of two frames that ignore the map. The page keeps no image reference,
// because the map is made in code.
//
// The quad is smooth and has no highlight. A rough surface sends a lamp's light back unevenly, and
// this map does not store where the light came from, so the two differ there. The second test holds that
// difference from three sides.
import { expect, test } from '@playwright/test';
import { testInOwnBrowser } from '../lib/own-browser.ts';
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

/** What the page publishes for a rough quad: the live light as a share of the map's, by side. */
interface RoughResult {
	tier: string;
	shares: Record<string, number>;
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

/**
 * The light of a rough quad under the live lamp, as a share of the light map's, from each side. The
 * figures are integrals of the rough surface's formula over the quad as each camera sees it.
 */
const ROUGH_SHARES = { front: 1.055, 'lamp-side': 1.066, 'far-side': 0.846 };
/** The most that a measured share may differ from its figure. */
const MOST_SHARE_ERROR = 0.02;
/** The wait for one path's frame. */
const PAGE_MS = 120_000;

for (const { gpu, tier } of PATHS) {
	testInOwnBrowser(`a light map draws the live light on ${tier}`, async ({ page }) => {
		test.setTimeout(PAGE_MS);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-contract.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightMapContractResult>(page, PAGE_MS);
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

	testInOwnBrowser(
		`a rough surface is brighter from the lamp's side than its light map on ${tier}`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			await page.setViewportSize({ width: 800, height: 600 });
			await page.goto(`lightmap-contract.html?gpu=${gpu}&preset=high&prepass=off&rough`);
			const result = await pageResult<RoughResult>(page, PAGE_MS);
			expect(result.error).toBeUndefined();
			expect(result.failures).toEqual([]);
			expect(result.tier).toBe(tier);
			console.log(`LIGHTMAPROUGH ${result.tier}: ${JSON.stringify(result.shares)}`);
			for (const [side, share] of Object.entries(ROUGH_SHARES))
				expect(Math.abs((result.shares[side] ?? 0) - share), side).toBeLessThan(MOST_SHARE_ERROR);
		},
	);
}
