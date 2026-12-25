// A scene that is swapped in sends its textures to the GPU while its setup runs, as a first scene
// does. The setup waits for its own uploads, which pass one frame's budget many times, so it ends
// with none waiting only when the engine sends them during the setup. The first frame after the
// swap then draws every texture, also when the scene replaces itself.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Outcome {
	ok: boolean;
	error?: string;
	failures: string[];
	uploads: { waitingAtFirst: number; waitingAtEnd: number }[];
	/** The color of each box, for each swap. */
	expected: number[][][];
	shown: number[][][];
}

/** How far a channel may lie from its texture's, in 8-bit steps. */
const TOLERANCE = 3;

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`a swapped scene uploads large textures in its setup, on ${gpu}`, async ({ page }) => {
		test.setTimeout(150_000);
		await page.goto(`scene-swap-textures.html?gpu=${gpu}`);
		const result = await pageResult<Outcome>(page, 120_000);
		expect(result.error).toBeUndefined();
		expect(result.ok).toBe(true);
		expect(result.failures).toEqual([]);
		const waitingAtFirst = result.expected[0]?.length;
		expect(result.uploads).toEqual([
			{ waitingAtFirst, waitingAtEnd: 0 },
			{ waitingAtFirst, waitingAtEnd: 0 },
		]);
		expect(result.shown.length).toBe(result.expected.length);
		for (const [round, boxes] of result.shown.entries())
			for (const [k, color] of boxes.entries())
				for (const [channel, value] of color.entries())
					expect(
						Math.abs(value - (result.expected[round]?.[k]?.[channel] as number)),
						`swap ${round}, box ${k} drew ${color}`,
					).toBeLessThanOrEqual(TOLERANCE);
	});
