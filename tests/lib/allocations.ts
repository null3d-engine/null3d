// Finds the places in a page's code that allocate, with Chrome's heap profiler, as
// `bun run bench:allocation` samples the engine's frame code. The page offers a loop, which runs
// the code under test many times. Once Chrome has optimized the loop, the profiler samples the
// allocations of a long run.
//
// Until Chrome fully optimizes a function, it stores fractions as number objects, so the warm-up
// runs the loop many times in short runs. Chrome optimizes in the background, and on a busy
// machine a round can still sample code that it has not finished. So a check samples again after
// more warm-up, a few times at most. Code that allocates does so in every round.
//
// A page whose engine runs on the page's own thread draws the engine's frames between the loop's
// runs, and the profiler samples those frames too. In the first seconds after the start, the
// browser has not yet optimized the code that runs once per frame, so that code boxes the numbers
// it computes, a few in each frame, until about 14 s after the start. The frame loop's own
// allocation check, `bun run bench:allocation`, waits 30 s for this reason. One frame in a sample
// then counts against the loop. So the check pauses such an engine first, as the loop under test
// needs no frames.
import type { Page } from '@playwright/test';

/** How a check warms the loop up and samples it. */
export interface SamplingPlan {
	/** Short runs of the loop before each round's sample, so that the browser optimizes it. */
	warmUpRuns: number;
	/** Iterations of each short run. */
	warmUpIterations: number;
	/** Iterations while the profiler samples, in each stretch of a round. */
	sampledIterations: number;
	/** The source files whose allocations count, by their address. */
	counted: RegExp;
	/**
	 * True for a page that runs an engine on its own thread. The check then pauses it through the
	 * page's `__null3dSetPaused`, so no frame runs while the profiler samples.
	 */
	pauseEngine?: boolean;
	/**
	 * Bytes per iteration that end the check at once when a place reaches them in both stretches of a
	 * round. A round then samples two stretches, one after the other. In one stretch alone they are a
	 * single event, such as fast code that the browser installs late, and the check samples the place
	 * again after more warm-up, as it does without this value.
	 */
	endAt?: number;
}

/** A place that allocates: its function, file and line, and its bytes per iteration. */
export interface Allocation {
	place: string;
	bytesPerIteration: number;
}

interface ProfileNode {
	callFrame: { functionName: string; url: string; lineNumber: number };
	selfSize: number;
	children: ProfileNode[];
}

/** The time the browser gets to finish optimizing in the background, before each sample. */
const OPTIMIZE_MS = 500;
/** The most rounds of warm-up and sampling. */
const ROUNDS = 3;
/** The frames after which the browser has optimized the code that a frame calls once. */
const FRAMES_TO_OPTIMIZE = 3_600;
/**
 * Bytes per frame that mean an object in each frame: the smallest is a number of 12 bytes, and the
 * profiler's estimate of it can read a little less.
 */
const OBJECT_IN_EACH_FRAME = 9;
/** Bytes between allocation samples: small, so even one object per iteration shows many times. */
const SAMPLING_INTERVAL = 64;
/**
 * The most bytes per iteration that a place may allocate: sampling noise, a few objects in a whole
 * run. One number object per iteration, the smallest real allocation, is 12 bytes per iteration.
 */
const MAX_BYTES_PER_ITERATION = 0.01;

/** Adds the bytes that each place in the counted files allocated, by its function and line. */
function placesIn(node: ProfileNode, counted: RegExp, found: Map<string, number>): void {
	const { functionName, url, lineNumber } = node.callFrame;
	if (node.selfSize > 0 && counted.test(url)) {
		const place = `${functionName || '(anonymous)'} ${url}:${lineNumber + 1}`;
		found.set(place, (found.get(place) ?? 0) + node.selfSize);
	}
	for (const child of node.children) placesIn(child, counted, found);
}

/**
 * The places in the counted files that allocate more than sampling noise per iteration of the
 * page's loop. `runLoop` runs the loop in the page: `runs` runs of `iterations` iterations each.
 */
export async function allocatingPlaces(
	page: Page,
	plan: SamplingPlan,
	runLoop: (iterations: number, runs: number) => Promise<unknown>,
): Promise<Allocation[]> {
	if (plan.pauseEngine)
		await page.evaluate(() => {
			const setPaused = (globalThis as { __null3dSetPaused?: (paused: boolean) => void })
				.__null3dSetPaused;
			if (!setPaused) throw new Error('the page offers no __null3dSetPaused to pause its engine');
			setPaused(true);
		});
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('HeapProfiler.enable');
	const { endAt = Number.POSITIVE_INFINITY, sampledIterations } = plan;
	const stretches = plan.endAt === undefined ? 1 : 2;
	let over: Allocation[] = [];
	for (let round = 0; round < ROUNDS; round++) {
		await runLoop(plan.warmUpIterations, plan.warmUpRuns);
		await page.waitForTimeout(OPTIMIZE_MS);
		const samples: Map<string, number>[] = [];
		for (let stretch = 0; stretch < stretches; stretch++) {
			// Garbage that an iteration makes dies young, so the profiler must keep the samples that
			// collections free.
			await cdp.send('HeapProfiler.startSampling', {
				samplingInterval: SAMPLING_INTERVAL,
				includeObjectsCollectedByMinorGC: true,
				includeObjectsCollectedByMajorGC: true,
			});
			await runLoop(sampledIterations, 1);
			const { profile } = await cdp.send('HeapProfiler.stopSampling');
			const found = new Map<string, number>();
			placesIn(profile.head as ProfileNode, plan.counted, found);
			samples.push(found);
		}
		const each = (place: string) =>
			samples.map((found) => (found.get(place) ?? 0) / sampledIterations);
		// A place counts only when it allocates in every stretch of the round: rapid code that the
		// browser installs late makes one burst in a stretch, and is left out.
		over = [...new Set(samples.flatMap((found) => [...found.keys()]))]
			.map((place) => ({
				place,
				bytesPerIteration: Math.max(...each(place)),
				least: Math.min(...each(place)),
			}))
			.filter(({ least }) => least > MAX_BYTES_PER_ITERATION)
			.map(({ place, bytesPerIteration }) => ({ place, bytesPerIteration }));
		if (over.length === 0 || over.some(({ place }) => Math.min(...each(place)) >= endAt)) break;
	}
	return over;
}

/**
 * The places in the counted files that allocate when a page calls its loop for one frame at a time.
 * `loop` names the loop's function on the page's global object.
 *
 * A long run of the loop cannot see every object that a frame makes. The browser builds such a loop
 * and all that it calls as one piece. A frame's calls stay apart, and a fraction that crosses a call
 * into a WebAssembly module, or into a function that the browser keeps apart, becomes an object in
 * every frame. So each frame here is a task of its own, as the browser runs a page's frames. The
 * warm-up is as long as the engine's own allocation check waits. A place that then makes an object
 * in each frame fails at once: a page can run it for minutes before the browser cures it. A place
 * with less is code that the browser finished during the sample, so the check samples it again.
 */
export function placesByFrame(page: Page, loop: string, counted: RegExp): Promise<Allocation[]> {
	const plan = {
		warmUpRuns: FRAMES_TO_OPTIMIZE,
		warmUpIterations: 1,
		sampledIterations: 1_000,
		counted,
		pauseEngine: true,
		endAt: OBJECT_IN_EACH_FRAME,
	};
	return allocatingPlaces(page, plan, (iterations, runs) =>
		page.evaluate(
			({ loop, frames }) => {
				const run = (globalThis as unknown as Record<string, (iterations: number) => void>)[loop];
				if (!run) throw new Error(`the page offers no ${loop}`);
				const { port1, port2 } = new MessageChannel();
				let left = frames;
				return new Promise<void>((done) => {
					port1.onmessage = () => {
						if (left-- > 0) {
							run(1);
							port2.postMessage(0);
							return;
						}
						port1.close();
						done();
					};
					port2.postMessage(0);
				});
			},
			{ loop, frames: iterations * runs },
		),
	);
}
