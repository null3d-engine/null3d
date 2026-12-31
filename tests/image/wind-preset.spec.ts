// The wind's readers keep the wind over changes of preset, which make the wind's grid at another
// size, or none on Low. The last grid then still reaches the readers: a push of the air, which the
// grid alone holds, moves them.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/**
 * The most that a reading may move over a change of preset: pixels for the plants, and hundredths
 * of the water's mean brightness for its crests.
 */
const STILL = 2;
/**
 * The least that a push of the air must move a reading: pixels for the strip's tip and the grass,
 * and hundredths of the water's mean brightness for its crests. The plants' sway flutters by a
 * fifth, so the page lets the push settle and averages readings across four seconds. On a Mac the
 * strip's tip moves 66 to 121 pixels, the grass 20 to 35 and the water 10 to 18, so this sits well
 * above the change tolerance and the noise.
 */
const PUSHED = 4;
/** The longest that a page may take to give its result. On CI's software GPU the six take 21 to 39 s. */
const PAGE_MS = 50_000;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const) {
	// Compatibility mode draws High as Medium, so High to Medium would keep the grid there. Medium has
	// the largest grid that the mode draws, so the change there is to Low, which keeps none. WebGL2
	// goes through them all in one page, and the slower WebGPU goes from the one grid to the other.
	const presets = {
		webgpu: ['high', 'medium'],
		compat: ['medium', 'low', 'medium'],
		webgl2: ['high', 'medium', 'low', 'high'],
	}[gpu];
	for (const readers of ['plants', 'water'] as const)
		test(`the ${readers} keep the wind over ${presets.join(', ')} on ${gpu}`, async ({ page }) => {
			// The page wait and as long again for its frames and the browser's own work.
			test.setTimeout(PAGE_MS * 2);
			await page.goto(
				`wind-preset.html?gpu=${gpu}&readers=${readers}&presets=${presets.join()}&still=${STILL}&pushed=${PUSHED}`,
			);
			const result = await pageResult<{
				error?: string;
				readings: [number, number][];
				changes: { preset: string; newTexture: boolean; box: number }[];
				pushed: [number, number];
			}>(page, PAGE_MS);
			expect(result.error).toBeUndefined();
			expect(result.changes).toEqual(
				presets.slice(1).map((preset) => ({
					preset,
					newTexture: true,
					box: preset === 'low' ? 0 : 64,
				})),
			);
			const [first, ...rest] = result.readings as [[number, number], ...[number, number][]];
			for (const [change, reading] of rest.entries())
				for (const k of [0, 1] as const)
					expect(
						Math.abs(reading[k] - first[k]),
						`reader ${k} after the change to ${presets[change + 1]}`,
					).toBeLessThan(STILL);
			for (const k of [0, 1] as const)
				expect(Math.abs(result.pushed[k] - first[k]), `reader ${k} in the push`).toBeGreaterThan(
					PUSHED,
				);
		});
}
