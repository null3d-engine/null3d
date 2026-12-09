// A light map's padding keeps a chart whose second texture coordinates collapse from drawing
// black, on each GPU path. The page draws a box whose TEXCOORD_1 puts every vertex at one point of
// the atlas, with a lit island away from that point. With the default padding the ring reaches the
// point and the frame is lit; with padding 0 the point stays black. The sketch also loads the model
// with lightMapUvCheck: 'error', which must refuse it with E1416. The page makes the model and the
// light map in code, so the test keeps no image reference.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes. */
interface LightmapPaddingResult {
	tier: string;
	refused?: string;
	paddedMean: number;
	plainMean: number;
	failures: string[];
	error?: string;
}

/** The least mean brightness, per channel, that the padded frame must reach. */
const LEAST_LIT = 20;
/** The most brightness, per channel, that the unpadded frame may show. */
const MOST_BLACK = 3;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS)
	test(`a light map's padding reaches a collapsed chart on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-padding.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightmapPaddingResult>(page, 240_000);
		console.log(
			`LIGHTMAPPADDING ${result.tier}: padded mean ${result.paddedMean.toFixed(1)}, unpadded mean ${result.plainMean.toFixed(1)}, refused ${result.refused}`,
		);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		// The check refused the model with the collapsed coordinates.
		expect(result.refused).toBe('E1416');
		// The ring reaches the sampled point, and the map without it leaves the point black.
		expect(result.paddedMean).toBeGreaterThan(LEAST_LIT);
		expect(result.plainMean).toBeLessThan(MOST_BLACK);
	});
