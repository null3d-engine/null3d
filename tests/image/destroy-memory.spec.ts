// Loads and destroys models 400 times on each GPU path: a skinned and animated fox with a
// texture, a face with morph targets, and a scene with stored raycast trees, with copies, an
// instance batch and raycasts each round. Two rules judge the memory:
//
// - The GPU memory of meshes and of textures may not grow past its figure at the end of a short
//   warm-up of fixed length. Each kind is judged on its own, every round, so a leak that also grows
//   the heap every round still fails here, at the round where its own figure first grows.
// - The WebAssembly heap may grow only at the allocator's pace. The engine's start-up takes longer
//   than a few rounds on a slow machine, and the heap never gives a page back, so it is bounded by
//   its growth over the run, not by a round from which it must hold.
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
 * page-a-round leak would add 400. So this bound sits well above the steps and far below a leak. The
 * round of the heap's last step, its settle, stays in the log as context, not as a verdict: it is
 * the allocator's clock, and it moves between runs of the same code.
 */
const GROWTH_PAGES_PER_100_ROUNDS = 4;

/** The bytes of one page of the engine's WebAssembly memory. */
const PAGE_BYTES = 65_536;

/**
 * The rounds after which the mesh and texture figures must hold. Both figures hold from the first
 * round on every machine measured, slow ones included, because the engine's start-up adds to the
 * heap and not to them. A few rounds give the first loads' uploads time to land.
 */
const WARM_ROUNDS = 5;

/** The GPU memory kinds that the test judges each round, with the names its failures give. */
const GPU_KINDS = [
	['meshBytes', 'mesh'],
	['textureBytes', 'texture'],
] as const;

/**
 * Each GPU memory kind that grew past its figure at the end of the warm-up: the kind, the first
 * round that holds more, and both figures.
 */
function gpuGrowth(checkpoints: readonly Checkpoint[], warmRounds: number): string[] {
	const reference = checkpoints.find((point) => point.round === warmRounds);
	if (!reference) return [`no checkpoint after round ${warmRounds}, the end of the warm-up`];
	const grown: string[] = [];
	for (const [field, kind] of GPU_KINDS) {
		const first = checkpoints.find(
			(point) => point.round > warmRounds && point[field] > reference[field],
		);
		if (first)
			grown.push(
				`${kind} memory grew at round ${first.round}: ${first[field]} bytes, against ${reference[field]} after round ${warmRounds}`,
			);
	}
	return grown;
}

/** The most steps of a GPU memory kind that the log names: a leak steps every round. */
const LOGGED_STEPS = 16;

/** The rounds where a GPU memory kind's figure changes, as `round: bytes`, from the first round. */
function steps(checkpoints: readonly Checkpoint[], field: (typeof GPU_KINDS)[number][0]): string {
	const all = checkpoints
		.filter((point, k) => k === 0 || point[field] !== checkpoints[k - 1]?.[field])
		.map((point) => `${point.round}: ${point[field]}`);
	const more = all.length - LOGGED_STEPS;
	return `${all.slice(0, LOGGED_STEPS).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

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
		const first = checkpoints[0] as Checkpoint;
		const last = checkpoints.at(-1) as Checkpoint;
		expect(last.round).toBe(ROUNDS);
		for (const [field, kind] of GPU_KINDS)
			console.log(`${gpu}: ${kind} bytes by round, ${steps(checkpoints, field)}`);
		expect(first.meshBytes).toBeGreaterThan(0);
		expect(first.textureBytes).toBeGreaterThan(0);
		// Soft, so a run that also breaks the heap bound reports both.
		expect.soft(gpuGrowth(checkpoints, WARM_ROUNDS)).toEqual([]);
		// The round of the heap's last step, kept as the allocator's clock beside its growth.
		const settled = checkpoints.find((point) => point.wasmBytes === last.wasmBytes) as Checkpoint;
		const added = ((last.wasmBytes ?? 0) - (first.wasmBytes ?? 0)) / PAGE_BYTES;
		console.log(
			`${gpu}: the heap settled at round ${settled.round} and added ${added} pages over ${ROUNDS} rounds`,
		);
		expect(first.wasmBytes).toBeGreaterThan(0);
		// The heap's steps are the allocator's, two pages at a time; only a growth at a leak's rate
		// fails.
		expect(added).toBeLessThanOrEqual(GROWTH_PAGES_PER_100_ROUNDS * (ROUNDS / 100));
	});
