// Loads and destroys models 400 times on each GPU path: a skinned and animated fox with a
// texture, a face with morph targets, and a scene with stored raycast trees, with copies, an
// instance batch and raycasts each round. The engine's start-up takes longer than a few rounds on
// a slow machine, and the heap never gives a page back, so the test finds the round from which the
// WebAssembly memory holds one figure — within a bounded warm-up — and requires it and the GPU
// memory of meshes and textures to stay there to the last round.
//
// Each checkpoint's measurement also asks Chrome for the page's memory, which Chrome answers at its
// next garbage collection, many seconds later. The job workers leave their loop for it meanwhile,
// and they still run the background tasks, such as the fox's clip resampling that its load waits
// for. A worker that took no tasks while it left would hold each round's fox load until Chrome
// answered, and the run would end long before its last round. Chrome for Testing on a Mac measures
// the page's memory; CI's software GPU browser does not, so only a run on a Mac reaches that path
// (.dev/implementation-notes.md, "Measuring the page's memory").
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Checkpoint {
	round: number;
	meshBytes: number;
	textureBytes: number;
	wasmBytes: number | null;
}

interface MemoryResult {
	error?: string;
	done: { hits?: number; error?: string };
	checkpoints: Checkpoint[];
	failures: string[];
}

/** The rounds that the page draws. */
const ROUNDS = 400;

/**
 * The most pages that the heap may add over the run, per hundred rounds. The heap does not grow
 * every round: it steps up two pages, 131,072 bytes, when an allocation's temporary peak passes the
 * pages it holds, and then holds that figure for dozens of rounds. WebGL2's 400 rounds stepped five
 * times, 10 pages, and WebGPU's twice, four pages, with the mesh and texture sets flat on both. A
 * page-a-round leak would add 400. So this bound sits well above the steps and far below a leak, and
 * the settle is kept in the result as context, not as the verdict: it names the round of the last
 * step, which is the allocator's clock. Drawn at the landed head, one run passed both paths where
 * CI's run failed WebGPU at round 395, which is the same code and the same head.
 */
const GROWTH_PAGES_PER_100_ROUNDS = 4;

/** The bytes of one page of the engine's WebAssembly memory. */
const PAGE_BYTES = 65_536;

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`loading and destroying models 400 times keeps the memory flat, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(330_000);
		await page.goto(`destroy-memory.html?gpu=${gpu}`);
		// The wait allows a machine twice as slow as the slowest of CI's runs at the whole render
		// scale (.dev/image-tests.md, "Tests on slow machines"), and the test's limit clears the wait.
		// Where the run's time went: the page's trail notes when each round's checkpoint came, in ms
		// since the page started, so a slow run shows whether its start or its rounds took the time.
		// It logs a run that runs out of time too.
		const logRounds = async () => {
			const trail = await page.evaluate(
				() => (globalThis as { __null3dProgress?: string[] }).__null3dProgress ?? [],
			);
			const at = (round: number) =>
				trail.find((line) => line.endsWith(` checkpoint after round ${round}`))?.split(' ')[0] ??
				'?';
			console.log(
				`${gpu}: rounds 1, 10, 100 and ${ROUNDS} ended at ${[1, 10, 100, ROUNDS].map((round) => `${at(round)} ms`).join(', ')} after the page started`,
			);
		};
		let result: MemoryResult;
		try {
			result = await pageResult<MemoryResult>(page, 300_000);
		} finally {
			await logRounds().catch(() => {});
		}
		expect(result.error).toBeUndefined();
		expect(result.done.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		// Every round's rays met the models, so each round built the meshes' trees.
		expect(result.done.hits).toBeGreaterThan(100);
		const checkpoints = result.checkpoints;
		const last = checkpoints.at(-1);
		expect(last?.round).toBe(ROUNDS);
		// The first round whose heap figure is the last one: from there the engine held one figure.
		const settled = checkpoints.findIndex((point) => point.wasmBytes === last?.wasmBytes);
		expect(settled).toBeGreaterThanOrEqual(0);
		const warm = checkpoints[settled] as Checkpoint;
		// The settle names the round of the last step, kept as the allocator's clock beside the growth.
		const added =
			((last?.wasmBytes ?? 0) - ((checkpoints[0] as Checkpoint).wasmBytes ?? 0)) / PAGE_BYTES;
		console.log(
			`${gpu}: the heap settled at round ${warm.round} and added ${added} pages over ${ROUNDS} rounds`,
		);
		// The heap's steps are the allocator's, two pages at a time; only a growth at a leak's rate
		// fails. The settle above the first figure stays in the log as the allocator's clock.
		expect(
			(last?.wasmBytes ?? 0) - ((checkpoints[0] as Checkpoint).wasmBytes ?? 0),
		).toBeLessThanOrEqual(GROWTH_PAGES_PER_100_ROUNDS * (ROUNDS / 100) * PAGE_BYTES);
		expect(warm.meshBytes).toBeGreaterThan(0);
		expect(warm.textureBytes).toBeGreaterThan(0);
		expect(warm.wasmBytes).toBeGreaterThan(0);
		const steady = checkpoints.slice(settled);
		expect(new Set(steady.map((point) => point.wasmBytes)).size).toBe(1);
		expect(new Set(steady.map((point) => point.meshBytes)).size).toBe(1);
		expect(new Set(steady.map((point) => point.textureBytes)).size).toBe(1);
	});
