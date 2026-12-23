// Loads and destroys models 400 times on each GPU path: a skinned and animated fox with a
// texture, a face with morph targets, and a scene with stored raycast trees, with copies, an
// instance batch and raycasts each round. Two rules judge the memory:
//
// - Three GPU memory figures may not grow past their figures at the end of a short warm-up of fixed
//   length: the core's count of mesh bytes and of texture bytes, and the texture bytes that the
//   thread that draws holds. Each kind is judged on its own, every round, so a leak that also grows
//   the heap every round still fails here, at the round where its own figure first grows. The
//   thread that draws reports no figure for a measurement in which it drew no frame, which a slow
//   software GPU can give, so the check skips such a checkpoint.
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
	gpuTextureBytes: number | null;
}

interface MemoryResult {
	error?: string;
	done: { hits?: number; error?: string };
	checkpoints: Checkpoint[];
	/**
	 * The checkpoints that waited for the thread that draws to free a round's textures. The warm-up's
	 * last checkpoint always waits until the figure holds still.
	 */
	waits: { round: number; ms: number; freed: boolean }[];
	failures: string[];
}

/** The rounds that the page draws. */
const ROUNDS = 400;

/**
 * The most pages that the heap may add over the run, per hundred rounds. The heap does not grow
 * every round: it steps up two pages, 131,072 bytes, when an allocation's temporary peak passes the
 * pages it holds, and then holds that figure for dozens of rounds. Most steps come where a table
 * that grows to a bound doubles: the texture slots' table and, on WebGL2, the batch slots' clusters.
 * Over 400 rounds WebGL2 stepped two to four times, four to eight pages, and WebGPU twice, four
 * pages, with the GPU figures flat on both. A page-a-round leak would add 400. So this bound sits
 * well above the steps and far below a leak. The round of the heap's last step, its settle, stays in
 * the log as context, not as a verdict: it is the allocator's clock, and it moves between runs of
 * the same code.
 */
const GROWTH_PAGES_PER_100_ROUNDS = 4;

/** The bytes of one page of the engine's WebAssembly memory. */
const PAGE_BYTES = 65_536;

/**
 * The rounds after which the GPU memory figures must hold. The core's mesh and texture figures hold
 * from the first round on every machine measured, slow ones included, because the engine's start-up
 * adds to the heap and not to them. The drawing thread's texture figure holds from the first round
 * on WebGPU and from the second on WebGL2. A few rounds give the first loads' uploads time to land.
 */
const WARM_ROUNDS = 5;

/** The GPU memory kinds that the test judges each round, with the names its failures give. */
const GPU_KINDS = [
	['meshBytes', 'mesh'],
	['textureBytes', 'texture'],
	['gpuTextureBytes', 'drawing thread texture'],
] as const;

type GpuField = (typeof GPU_KINDS)[number][0];

/** The checkpoints that hold a figure of a memory kind, with that figure. */
function measured(checkpoints: readonly Checkpoint[], field: GpuField | 'wasmBytes') {
	return checkpoints.flatMap((point) => {
		const bytes = point[field];
		return bytes === null ? [] : [{ round: point.round, bytes }];
	});
}

/**
 * Each GPU memory kind that grew past its figure at the end of the warm-up: the kind, the first
 * round that holds more, and both figures. A kind with no figure after the warm-up fails too.
 */
function gpuGrowth(checkpoints: readonly Checkpoint[], warmRounds: number): string[] {
	const grown: string[] = [];
	for (const [field, kind] of GPU_KINDS) {
		const figures = measured(checkpoints, field);
		const reference = figures.find((point) => point.round >= warmRounds);
		if (!reference) {
			grown.push(`${kind} memory has no figure after round ${warmRounds}, the end of the warm-up`);
			continue;
		}
		const first = figures.find(
			(point) => point.round > reference.round && point.bytes > reference.bytes,
		);
		if (first)
			grown.push(
				`${kind} memory grew at round ${first.round}: ${first.bytes} bytes, against ${reference.bytes} after round ${reference.round}`,
			);
	}
	return grown;
}

/** The most steps of a GPU memory kind that the log names: a leak steps every round. */
const LOGGED_STEPS = 16;

/**
 * The rounds where a memory kind's figure changes, as `round: bytes`, from its first figure, and
 * the number of checkpoints without one.
 */
function steps(checkpoints: readonly Checkpoint[], field: GpuField | 'wasmBytes'): string {
	const figures = measured(checkpoints, field);
	const missing = checkpoints.length - figures.length;
	const all = figures
		.filter((point, k) => k === 0 || point.bytes !== figures[k - 1]?.bytes)
		.map((point) => `${point.round}: ${point.bytes}`);
	const more = all.length - LOGGED_STEPS;
	const shown = `${all.slice(0, LOGGED_STEPS).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
	return missing > 0 ? `${shown}; no figure at ${missing} checkpoints` : shown;
}

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`loading and destroying models 400 times keeps the memory flat, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(330_000);
		// Two job workers, which the first round's loads start. The engine starts more as loads wait on
		// a busy machine, and the stack of each would count as growth.
		await page.goto(`destroy-memory.html?gpu=${gpu}&warm=${WARM_ROUNDS}&jobs=2`);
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
		const waits = result.waits;
		const shown = waits
			.slice(0, LOGGED_STEPS)
			.map(({ round, ms, freed }) => `${round}: ${ms} ms${freed ? '' : ', not freed'}`);
		console.log(
			`${gpu}: ${waits.length} checkpoints waited for the drawing thread's frees${shown.length > 0 ? `, ${shown.join('; ')}` : ''}${waits.length > LOGGED_STEPS ? ', and more' : ''}`,
		);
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
		console.log(`${gpu}: heap bytes by round, ${steps(checkpoints, 'wasmBytes')}`);
		expect(first.wasmBytes).toBeGreaterThan(0);
		// The heap's steps are the allocator's, two pages at a time; only a growth at a leak's rate
		// fails.
		expect(added).toBeLessThanOrEqual(GROWTH_PAGES_PER_100_ROUNDS * (ROUNDS / 100));
	});
