// A sketch replaces the geometry that it draws in every frame, and at once fills the memory that
// comes free, on every GPU path and in every threading mode. Another does the same with its batches
// of instances, and moves the rows of two more. The thread that draws uploads a mesh and the rows'
// matrices straight from the memory that keeps them, so that memory must stay as it was until the
// upload is done, also when the GPU goes away in between. The ?replay-delay= switch makes that
// thread replay each list late, so the sketch thread's next step runs first. Each frame captured
// meanwhile must show the picture from before.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface ChurnResult {
	error?: string;
	middle: number[];
	corner: number[];
	during: number;
	odd: number;
	latency: string;
	heard: string[];
	failures: string[];
}

/** The thread that draws waits this long before each replay: far longer than a step. */
const REPLAY_DELAY_MS = 50;

const MODES = [
	['pipelined', '', 'pipelined'],
	['low latency', '&latency=low', 'low'],
	['single-threaded', '&threads=off', 'single'],
] as const;

const CHURNS = [
	['geometry', '', []],
	['instances', '&instances', []],
	// After a loss the engine draws at its lowest quality for a while. The switch keeps the quality, so
	// the pictures from before and after can be compared.
	['instances', '&instances&lose&tier=off', ['lost', 'ready']],
] as const;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [name, query, latency] of MODES)
		for (const [what, churn, heard] of CHURNS)
			test(`${what} replaced in every frame ${what === 'geometry' ? 'draws' : 'draw'} whole${heard.length > 0 ? ' after a GPU loss' : ''}, ${name}, on ${gpu}`, async ({
				page,
			}) => {
				await page.goto(
					`mesh-churn.html?gpu=${gpu}&replay-delay=${REPLAY_DELAY_MS}${query}${churn}`,
				);
				const result = await pageResult<ChurnResult>(page, 60_000);
				expect(result.error).toBeUndefined();
				expect(result.failures).toEqual([]);
				expect(result.heard).toEqual(heard);
				expect(result.latency).toBe(latency);
				// The shape covers the middle of the picture and leaves its corner to the background.
				expect(result.middle).not.toEqual(result.corner);
				expect(result.during).toBeGreaterThanOrEqual(5);
				expect(result.odd).toBe(0);
			});
