// GPU occlusion culling on the WebGPU tiers: in a room whose walls hide most of a field of spheres,
// the engine with occlusion culling draws every view of a fast-turning camera as the engine without
// it does, pixel for pixel. Each turn faces another wall, so the objects that drew in the frame
// before are the wrong ones, and the second phase must draw the rest in the same frame. The image
// tests check the culled scenes in hold mode, where every object draws in the second phase.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface OcclusionResult {
	error?: string;
	tier: string;
	occlusion: { off: boolean; on: boolean };
	levels: { off: number; on: number };
	directDraws: boolean;
	views: number;
	differingPixels: number[];
	failures: string[];
}

// A view drawn without the culling's passes matches by default, so the page holds them on in every
// frame: the check of what the culling saves can turn them off. It also keeps the indirect draws,
// since the direct-draw path, which a start-up probe picks where indirect draws measure slower,
// culls on the CPU and runs no GPU occlusion culling.
const TIERS = [
	{ tier: 'webgpu', query: 'gpu=webgpu&occlusion-check=off&direct=off' },
	{ tier: 'webgpu-compat', query: 'gpu=compat&occlusion-check=off&direct=off' },
] as const;

/**
 * True on the software GPU, which draws the comparison without multisampling. Its MSAA keeps a
 * sample of an occluded sphere's coarse level of detail at the sphere's silhouette where the wall
 * that hides it covers the pixel, and the engine without culling draws that sphere where the
 * engine with culling hides it. Without MSAA the two draw every sample the same.
 */
const softwareGpu = () => test.info().project.name.includes('swiftshader');

for (const { tier, query } of TIERS)
	test(`GPU occlusion culling draws what culling without it draws on ${tier}`, async ({ page }) => {
		// CI's software GPU drew this room in 90 to 96 seconds on the webgpu tier, and its
		// compatibility tier published nothing in 120 on two runs. The waits allow a run twice as
		// slow as the webgpu tier's, and the test's limit clears them.
		test.setTimeout(270_000);
		await page.goto(`gpu-occlusion.html?${query}&antialias=${softwareGpu() ? 'none' : 'msaa'}`);
		const result = await pageResult<OcclusionResult>(page, 240_000);
		console.log(`occlusion on ${tier}: ${JSON.stringify(result)}`);
		expect(result.error).toBeUndefined();
		expect(result.tier).toBe(tier);
		expect(result.failures).toEqual([]);
		expect(result.occlusion).toEqual({ off: false, on: true });
		expect(result.directDraws).toBe(false);
		// Both engines draw the spheres at the same planned levels, so a level that the culling
		// picks wrong shows in the image, and a level that arrives late does not.
		expect(result.levels.on).toBeGreaterThan(0);
		expect(result.levels.off).toBe(result.levels.on);
		expect(result.differingPixels).toEqual(new Array(result.views).fill(0));
	});
