// The water state grid, compared with the same solver on the page's own thread. The page pushes the
// grid for thirty frames, reads a square back through the engine, waits thirty more frames and reads
// it again, so a solver that differs between the compute and fragment forms, loses a push or turns
// the rows over shows on every GPU path.
import { expect, type Page, test } from '@playwright/test';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

const PAGE_WAIT = 120_000;
test.describe.configure({ mode: 'parallel', timeout: PAGE_WAIT + 30_000 });

interface StateResult {
	ok?: boolean;
	tier: string;
	mode: unknown;
	/** The two reads: each a row of texels, four numbers each. */
	gpu: number[][];
	cpu: number[][];
	frames: number[];
	origin: number[];
	size: number[];
	cell: number[];
	error?: string;
}

/** The most that each channel may differ from the thread's solver, in its own unit. */
const TOLERANCE = [0.004, 0.016, 0.01, 0.03];

async function state(page: Page, query: string): Promise<StateResult> {
	await page.goto(`water-state.html?${query}`);
	const result = await pageResult<StateResult>(page, PAGE_WAIT);
	expect(result.ok).toBe(true);
	expect(result.error).toBeUndefined();
	return result;
}

/** The largest difference between the GPU and CPU rows for one channel. */
function worst(gpu: readonly number[], cpu: readonly number[], channel: number): number {
	let most = 0;
	for (let at = channel; at < gpu.length; at += 4)
		most = Math.max(most, Math.abs((gpu[at] as number) - (cpu[at] as number)));
	return most;
}

// The solver runs on the GPU alone, so the thread modes add nothing to its paths.
for (const { gpu, tier } of modeCells().filter(({ mode }) => mode.name === 'pipelined')) {
	test(`the water state grid matches the solver on this thread on ${tier}`, async ({ page }) => {
		const result = await state(page, `gpu=${gpu}`);
		expect(result.tier).toBe(tier);
		expect(result.gpu.length).toBe(2);
		expect(result.cpu.length).toBe(2);
		for (let round = 0; round < 2; round++) {
			const gpu = result.gpu[round] as number[];
			const cpu = result.cpu[round] as number[];
			expect(cpu.length).toBe(12 * 12 * 4);
			expect(gpu.length).toBe(cpu.length);
			for (let channel = 0; channel < 4; channel++)
				expect(worst(gpu, cpu, channel), `round ${round} channel ${channel}`).toBeLessThan(
					TOLERANCE[channel] as number,
				);
		}
		// The push must reach the state, in height and in foam, on the GPU as on the thread.
		let mostHeight = 0;
		let mostFoam = 0;
		for (const text of result.gpu as number[][]) {
			for (let at = 0; at < (text as number[]).length; at += 4) {
				mostHeight = Math.max(mostHeight, Math.abs((text as number[])[at] as number));
				mostFoam = Math.max(mostFoam, (text as number[])[at + 2] as number);
			}
		}
		expect(mostHeight).toBeGreaterThan(0.005);
		expect(mostFoam).toBeGreaterThan(0.1);
		// The state moves after the pushes stop, so the second read is not a still image.
		let moved = 0;
		const first = result.gpu[0] as number[];
		const later = result.gpu[1] as number[];
		for (let at = 0; at < first.length; at += 4)
			moved = Math.max(moved, Math.abs((first[at] as number) - (later[at] as number)));
		expect(moved).toBeGreaterThan(0.001);
	});
}
