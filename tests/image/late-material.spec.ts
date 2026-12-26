// An object with a new custom material, added during play with no warm-up, is absent until its
// pipeline is built, and what lies behind it shows. On WebGPU the depth prepass and the occluders'
// pass of GPU occlusion culling draw its depth with a pipeline that other objects share, which can
// be there long before the material's own. Depth without its color would leave a hole.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface LateMaterialResult {
	error?: string;
	tier: string;
	wall: number;
	holesBefore: number;
	framesWithout: number;
	holes: number;
	box: number;
	failures: string[];
}

/** The pixels of the page's canvas, which the wall fills before the box comes. */
const CANVAS_PIXELS = 320 * 180;
/** The fewest pixels that the box covers at the page's size. */
const BOX_PIXELS = 1000;

for (const [tier, query] of [
	['webgpu', 'prepass=on&occlusion=off'],
	['webgpu', 'prepass=on&occlusion=on'],
	['webgpu', 'prepass=off&occlusion=on'],
	['compat', 'prepass=on&occlusion=off'],
	['webgl2', 'prepass=on'],
] as const)
	test(`a new custom material added in play leaves no hole, ${tier}, ${query}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.goto(`late-material.html?gpu=${tier}&${query}`);
		const result = await pageResult<LateMaterialResult>(page, 110_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier === 'compat' ? 'webgpu-compat' : tier);
		expect(result.wall).toBe(CANVAS_PIXELS);
		expect(result.holesBefore).toBe(0);
		// The pipeline built in play, so the test saw frames without the box.
		expect(result.framesWithout).toBeGreaterThan(0);
		expect(result.box).toBeGreaterThan(BOX_PIXELS);
		expect(result.holes).toBe(0);
	});
