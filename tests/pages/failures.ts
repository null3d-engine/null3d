// Failures after the start, and engines that follow one another on one canvas. ?case= picks one:
// - fault: the engine's frame step throws once, and the page must hear E1404 while it stays
//   responsive. E1404 ends the engine's frames, so its `onStop` handlers run once, after the
//   failure handler has heard why, and one added after the destroy runs at once. The first stop
//   handler throws, and the others still run.
// - stop-order: the page destroys a running engine. Its stop handlers run as destroy() begins,
//   after the stop has begun, and one that throws, then or added late, stops neither the others
//   nor the destroy.
// - material-fault: the sketch creates a custom material after the start, and the test blocks the
//   download of its builds, so the page must hear E1424 while it stays responsive.
// - job-fault: the test makes a job worker fail inside the job system (it rewrites the job
//   worker's script), and the page must hear E1404 while it stays responsive. The sketch gives the
//   job workers parallel work, so the engine starts them; the page waits for the worker's fault
//   before it waits for the report, since a slow machine reaches that point slowly. A failure during
//   the start comes as the start's rejection, and a page that saw no fault says so in its result.
// - late-handler: the engine's frame step throws before the page attaches its failure handler, as a
//   page that does its own work before it listens does. The first handler must still hear E1404.
// - wrong-version: the test rewrites a worker's script so that its ready reply reports another
//   engine version. The start must reject with E1438, and the message must name both versions and
//   both cache folders.
// - wrong-job-version: the test rewrites the job worker's script, and the sketch creates its
//   parallel batch after the start, so the worker starts while the page listens. The page must hear
//   E1438 through its failure handler, and its stop handlers must run once, before it destroys the
//   engine.
// - retry-after-e1404: the test rewrites the render worker's script so that it faults after it
//   answers a capture. The page starts an engine, calls capture, hears E1404 after the start,
//   destroys the engine, and retries once on the same canvas. With &faults=every the retry fails
//   too, and the page must stop after its one retry and report the second failure.
// - retry-e1438 and retry-e1424: the same bounded rule hears E1438 or E1424. The page must not
//   retry them, because both are deterministic, and must report the error and its fix instead.
// - same-canvas: an engine starts, and is destroyed without a wait while a second one starts on the
//   same canvas, as React's StrictMode does. A third start follows at once. With &pattern=then, the first start is destroyed once
//   it resolves; with &pattern=abort, it is cancelled. The second must draw, with no more workers
//   than one engine has. Once the canvas leaves the page, no worker stays, and in the modes where a
//   worker drew, a later engine on the canvas fails with E1419.
// - two-live: a second engine on the canvas of a running one fails with E1419.
// - slow-stop: the test rewrites the render worker's script so that its thread is busy for longer
//   than the other workers' stop limit before it answers the stop, as a WebGL2 context's release
//   is while a slow GPU finishes its frames. The page destroys an engine and starts another on the
//   same canvas, which must draw. It reports how long the destroy took.
// - silent-stop: the test rewrites the render worker's script so that it never answers the stop, as
//   a worker whose GPU hangs. The page destroys an engine and, without waiting, starts another on
//   the same canvas, then one more after the destroy resolves. It reports how long the destroy and
//   the waiting start took, and how each start ended.
// - setup-retry: an engine whose sketch's setup throws fails its start, and the page retries at
//   once on the same canvas with a sketch that works, which must draw. The worker that held the
//   canvas still runs after such a failure and answers the stop, so the canvas stays usable.
// - after-destroy: a sketch on the page's thread calls the engine after destroy(), and again once
//   a second engine runs: both calls fail with E1420.
// - named-work: the sketch names work with `ctx.engine.settleAfter`, and the test refuses the file
//   that it loads. `engine.sceneBuilt` and `engine.settled` must reject, `onSketchError` must hear
//   the failure once, and the engine must draw on. The page gives the time of each signal after the
//   failure, and whether the start calibrates. With &work=stopped, the page destroys the
//   engine while the named work runs, and must hear nothing of that work. With &work=setup, the
//   setup also names work that has failed already, and the `onSketchError` option throws at each
//   failure: the start must end, and the engine's own handler must hear the later failure.
// - held-work: the page stores a note that the browser's builds stall and a build's note that it
//   wrote a list of the held materials, and the sketch marks work that holds the first frame. The
//   page waits for the test to see the list's download, ends the work, and reports whether the
//   list downloaded before the first frame.
import { createEngine, type Engine, type EngineError } from '@null3d/engine';
import { STALLS_TO_SKIP } from '../../packages/engine/src/page/pipeline-store';
import { START_FILES_SLOT } from '../../packages/engine/src/page/start-files';
import { VERSION } from '../../packages/engine/src/shared/version';
import { framesDrawn } from './lib/measure';
import { liveWorkers, progress, progressTrail, run } from './lib/result';
import type { FailuresSketch } from './sketches/failures-sketch';

const params = new URLSearchParams(location.search);
const sketch = new URL('./sketches/failures-sketch.ts', import.meta.url);
/** How long the page waits for a failure, and how often its own timer ticks meanwhile. */
const REPORT_MS = 15_000;
const TICK_MS = 50;
/**
 * How long the job worker pages give the engine to start a job worker, and the worker to reach its
 * fault. The engine starts none at first: it asks for them once its frames show enough parallel
 * work, which a slow GPU draws slowly. On a slow machine this can take longer than the wait for the
 * failure itself.
 */
const JOB_WORKER_WAIT_MS = 60_000;
/** How long the retry case waits for the injected fault after it captures a frame. */
const FAULT_WAIT_MS = 20_000;
/** The attempts that the retry case makes before a test guard stops an unbounded rule. */
const RETRY_GUARD = 3;
/** The page's trail entry of a job worker that reported ready, which means the job system runs it. */
const JOB_WORKER_READY = /null3d-job-\d+: ready$/;

const canvas = document.querySelector('canvas') as HTMLCanvasElement;

/** Starts an engine on the page's canvas, and waits for its first frame. */
async function started(url = sketch, signal?: AbortSignal): Promise<Engine> {
	const engine = await createEngine({ canvas, sketch: url, signal });
	await engine.firstFrame;
	return engine;
}

/**
 * How a promise of the engine ended: resolved, or the code and message that it rejected with, and
 * when, on the page's clock.
 */
const ending = (promise: Promise<void>): Promise<{ code: string; message: string; at: number }> =>
	promise.then(
		() => ({ code: 'resolved', message: '', at: performance.now() }),
		(error: EngineError) => ({ code: error.code, message: error.message, at: performance.now() }),
	);

/** How long the page waits for the test to answer the held load after the stop began. */
const HELD_ANSWER_MS = 5000;
/** How the page and the test meet over the held load: the stop began, and the test answered. */
interface HeldLoad {
	destroying?: boolean;
	heldAnswered?: () => void;
}

/**
 * Runs the sketch whose named work fails, at its file's refusal, at the engine's stop with
 * `work` 'stopped', or in the setup too with `work` 'setup', and reports what the page heard of
 * it.
 */
async function namedWork(work: string | null): Promise<Record<string, unknown>> {
	const unhandled: string[] = [];
	addEventListener('unhandledrejection', (event) => unhandled.push(String(event.reason)));
	const url = new URL('./sketches/named-work-sketch.ts', import.meta.url);
	if (work) url.searchParams.set('work', work);
	const stopped = work === 'stopped';
	const throws = work === 'setup';
	/** What the option's handler and the engine's handler heard. */
	const option: string[] = [];
	const handler: string[] = [];
	const loading = Promise.withResolvers<void>();
	const heard = Promise.withResolvers<void>();
	/** When the option's handler heard the last failure, on the page's clock. */
	let heardAt = 0;
	const engine = await createEngine({
		canvas,
		sketch: url,
		onSketchError: (error) => {
			heardAt = performance.now();
			option.push(error.message);
			if (throws) throw new Error('the page handler failed on purpose');
		},
		onSketchMessage: (name, data) => {
			if (name === 'unhandled') unhandled.push(String(data));
			else if (name === 'loading') loading.resolve();
		},
	});
	engine.onSketchError((error) => {
		handler.push(error.message);
		heard.resolve();
	});
	const signals = Promise.all([ending(engine.sceneBuilt), ending(engine.settled)]);
	const checked = engine.presetChecked.then(() => performance.now());
	await engine.firstFrame;
	progress('first frame');
	if (stopped) {
		await loading.promise;
		// The test answers the held load once the stop has begun, so the load ends after it.
		const answered = new Promise<void>((resolve) => {
			(globalThis as HeldLoad).heldAnswered = resolve;
		});
		(globalThis as HeldLoad).destroying = true;
		await engine.destroy();
		// A sketch worker that the stop ended may never have sent the request.
		await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, HELD_ANSWER_MS))]);
	} else {
		engine.postToSketch('load');
	}
	const [built, settled] = await signals;
	progress('the signals ended');
	// The page hears the failure and the signals' rejections in either order.
	if (!stopped)
		await Promise.race([
			heard.promise,
			new Promise((resolve) => setTimeout(resolve, HELD_ANSWER_MS)),
		]);
	/** The time of each signal after the failure, and whether the calibration found a result. */
	const after = {
		built: built.at - heardAt,
		settled: settled.at - heardAt,
		checked: (await checked) - heardAt,
		measured: engine.mode.presetCheck !== null,
		calibrates: engine.mode.calibrates,
	};
	const frames = stopped ? 0 : await framesDrawn(engine);
	// A second report of the failure, or an unhandled rejection, comes within this time.
	await new Promise((resolve) => setTimeout(resolve, 500));
	const marks = ['scene-built', 'settled'].filter((mark) =>
		canvas.hasAttribute(`data-null3d-${mark}`),
	);
	if (!stopped) await engine.destroy();
	return { built, settled, option, handler, unhandled, frames, marks, after };
}

/** The early core script that the held-work case names, beside which its materials list lies. */
const HELD_START = 'held-start.js';
/** How long the held-work case waits for the test to see the list's download. */
const LIST_WAIT_MS = 20_000;

/**
 * Starts the sketch whose marked work holds the first frame, where the stored note says the
 * browser's builds stall and the build wrote a list of the held materials, and reports what the
 * hold did. The test answers the list's download and sets `listAsked`.
 */
async function heldWork(): Promise<Record<string, unknown>> {
	const url = new URL('./sketches/named-work-sketch.ts', import.meta.url);
	url.searchParams.set('work', 'held');
	const note = { facts: JSON.stringify([VERSION, navigator.userAgent]), stalls: STALLS_TO_SKIP };
	localStorage.setItem(`null3d.builds-ahead-stall:${url.href}`, JSON.stringify(note));
	(globalThis as Record<symbol, unknown>)[START_FILES_SLOT] = {
		base: new URL(HELD_START, location.href).href,
		held: 1,
	};
	const scope = globalThis as { listAsked?: boolean };
	let firstFrame = false;
	const engine = await createEngine({ canvas, sketch: url });
	void engine.firstFrame.then(() => {
		firstFrame = true;
	});
	const asked = performance.now();
	while (!scope.listAsked && performance.now() - asked < LIST_WAIT_MS)
		await new Promise((resolve) => setTimeout(resolve, 50));
	const listBeforeFirstFrame = scope.listAsked === true && !firstFrame;
	progress('the materials list downloaded');
	engine.postToSketch('load');
	await engine.firstFrame;
	const frames = await framesDrawn(engine);
	await engine.destroy();
	return { listAsked: scope.listAsked === true, listBeforeFirstFrame, frames };
}

/**
 * Waits for the engine's first failure, while a timer on the page counts its ticks. A page whose
 * thread hangs counts none, and never publishes a result. `premise` is a condition that the case
 * rests on, such as a job worker that hit its fault: the wait for the failure starts once it holds,
 * and its absence appears among the messages, so a result with no code says why.
 */
async function firstFailure(
	engine: Engine,
	premise?: { holds: () => boolean; limitMs: number; missing: () => string },
): Promise<Record<string, unknown>> {
	const failures: EngineError[] = [];
	let seen = false;
	/** The handlers in the order they ran. */
	const order: string[] = [];
	engine.onFailure((error) => {
		failures.push(error);
		seen = true;
		order.push('failure');
	});
	engine.onStop(() => {
		order.push('throwing stop');
		throw new Error('a stop handler failed on purpose');
	});
	// How often the engine said that it stopped drawing: once, at a failure that ends its frames.
	let stops = 0;
	engine.onStop(() => {
		stops++;
		order.push('stop');
	});
	let ticks = 0;
	const timer = setInterval(() => ticks++, TICK_MS);
	const messages: string[] = [];
	let ready = true;
	if (premise) {
		const premiseDeadline = performance.now() + premise.limitMs;
		while (!seen && !premise.holds() && performance.now() < premiseDeadline)
			await new Promise((resolve) => setTimeout(resolve, TICK_MS));
		ready = seen || premise.holds();
		if (!ready) messages.push(premise.missing());
	}
	const deadline = performance.now() + REPORT_MS;
	while (ready && failures.length === 0 && performance.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, TICK_MS));
	// Later reports of the same failure, from the other threads it reached.
	await new Promise((resolve) => setTimeout(resolve, 500));
	clearInterval(timer);
	await engine.destroy();
	// A handler added after the stop runs at once.
	let lateStop = false;
	engine.onStop(() => {
		lateStop = true;
	});
	for (const error of failures) messages.push(error.message.split(' See ')[0] ?? error.message);
	return {
		codes: failures.map((error) => error.code),
		messages,
		ticks,
		stops,
		lateStop,
		order,
	};
}

/**
 * Destroys a running engine whose stop handlers record when they ran. The second asks for a
 * capture, which fails once the stop has begun.
 */
async function stopOrder(engine: Engine): Promise<Record<string, unknown>> {
	const order: string[] = [];
	let captureCode = 'none';
	let captured: Promise<void> | undefined;
	engine.onStop(() => {
		order.push('throwing stop');
		throw new Error('a stop handler failed on purpose');
	});
	engine.onStop(() => {
		order.push('stop');
		captured = engine.capture().then(
			() => {},
			(error: EngineError) => {
				captureCode = error.code;
			},
		);
	});
	order.push('destroy called');
	const destroyed = engine.destroy();
	order.push('destroy returned');
	await destroyed;
	order.push('destroyed');
	await captured;
	// A handler added after the stop runs at once, and one that throws leaves onStop to return.
	engine.onStop(() => {
		throw new Error('a late stop handler failed on purpose');
	});
	order.push('late handler added');
	return { order, captureCode };
}

/**
 * Resolves once the sketch has armed its frame-step fault. The engine's next clock read throws, and
 * the sketch's message reaches the page after that, so the engine has failed by then.
 */
function faultArmed(engine: Engine): Promise<void> {
	return new Promise((resolve) => {
		// A message that arrived before this call is replayed inside it, before the remover is assigned.
		let off = () => {};
		off = engine.onSketchMessage((name) => {
			if (name !== 'fault-armed') return;
			off();
			resolve();
		});
	});
}

/** The code of a failed call, or 'none'. */
function codeOf(call: () => unknown): string {
	try {
		call();
		return 'none';
	} catch (error) {
		return (error as EngineError).code ?? String(error);
	}
}

/**
 * True when the page may start a new engine after this failure: once, and only after E1404, whose
 * cause can pass. E1438 and E1424 are deterministic, so a retry meets them again.
 */
function mayRetry(code: string, retried: boolean): boolean {
	return code === 'E1404' && !retried;
}

/**
 * Waits until an engine error carries its fix text. A start's error arrives with its fix. A
 * failure after the start reaches its handler first: the thread loads the fix text at that first
 * error and replaces the message a moment later. `fragment` is part of the fix that the case
 * expects, so the page reports the fix as a reader sees it.
 */
async function withFix(error: EngineError, fragment: string): Promise<EngineError> {
	const deadline = performance.now() + 10_000;
	while (!error.message.includes(fragment) && performance.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, 25));
	return error;
}

run('failures', async () => {
	const which = params.get('case');
	if (which === 'fault' || which === 'material-fault') {
		const faulty = new URL(sketch);
		faulty.searchParams.set('fault', which === 'fault' ? 'step' : 'material');
		return firstFailure(await started(faulty));
	}
	if (which === 'stop-order') return stopOrder(await started());
	if (which === 'late-handler') {
		const faulty = new URL(sketch);
		faulty.searchParams.set('fault', 'step');
		faulty.searchParams.set('report-armed', '');
		const engine = await started(faulty);
		// The engine fails before any handler listens, as it does when a page attaches its handler
		// after its own work. The handler that attaches now must still hear the failure.
		await faultArmed(engine);
		return firstFailure(engine);
	}
	if (which === 'job-fault') {
		// The rewritten worker says here that it is about to fail.
		let thrown = false;
		new BroadcastChannel('job-fault').onmessage = () => {
			thrown = true;
		};
		const busy = new URL(sketch);
		// Enough parallel work to start the job workers, the first of which fails.
		busy.searchParams.set('rows', '100000');
		// On a slow GPU the worker can fail during the start, which then rejects with the failure.
		const engine = await started(busy).catch((error: EngineError) => error);
		if (engine instanceof Error)
			return { codes: [engine.code], messages: [engine.message.split(' See ')[0]], ticks: 1 };
		return firstFailure(engine, {
			holds: () => thrown,
			limitMs: JOB_WORKER_WAIT_MS,
			missing: () =>
				`${
					progressTrail().some((step) => JOB_WORKER_READY.test(step))
						? 'the job worker did not reach its fault'
						: 'no job worker started'
				} within ${JOB_WORKER_WAIT_MS / 1000} s`,
		});
	}
	if (which === 'wrong-job-version') {
		const busy = new URL(sketch);
		// The batch appears after the start, so its parallel work starts a job worker once the page
		// has attached its failure handlers.
		busy.searchParams.set('rows', '100000');
		busy.searchParams.set('rows-at', '20');
		// On a slow GPU the worker can fail during the start, which then rejects with the failure.
		const engine = await createEngine({ canvas, sketch: busy }).catch(
			(error: EngineError) => error,
		);
		if (engine instanceof Error)
			return {
				codes: [engine.code],
				messages: [engine.message.split(' See ')[0] ?? engine.message],
				stops: 0,
				duringStart: true,
			};
		const failures: EngineError[] = [];
		/** The stop handlers that ran before the page destroyed the engine. */
		let stops = 0;
		engine.onFailure((error) => failures.push(error));
		engine.onStop(() => stops++);
		const deadline = performance.now() + JOB_WORKER_WAIT_MS;
		while (failures.length === 0 && performance.now() < deadline)
			await new Promise((resolve) => setTimeout(resolve, 10));
		const codes = failures.map((error) => error.code);
		const messages = failures.map((error) => error.message.split(' See ')[0] ?? error.message);
		const stopsBeforeDestroy = stops;
		await engine.destroy();
		return { codes, messages, stops: stopsBeforeDestroy, duringStart: false };
	}
	if (which === 'wrong-version') {
		return await createEngine({ canvas, sketch }).then(
			(engine) => engine.destroy().then(() => ({ code: 'none' })),
			(error: EngineError) => ({ code: error.code, message: error.message }),
		);
	}
	if (which === 'retry-after-e1404') {
		// With every fault the retry fails too, so the page must stop after its one retry. Without
		// it the retry draws, and the page keeps that engine.
		const every = params.get('faults') === 'every';
		const codes: string[] = [];
		const messages: string[] = [];
		let attempts = 0;
		let retried = false;
		let frames = 0;
		let retryError: string | undefined;
		let stopped = false;
		let renderThread: string | undefined;
		// A test guard stops an unbounded rule, so a missing bound fails the test rather than
		// looping until the page's result timeout.
		while (attempts < RETRY_GUARD) {
			attempts++;
			let engine: Engine;
			try {
				engine = await started();
				renderThread ??= engine.mode.renderThread;
			} catch (caught) {
				retryError = (caught as EngineError).code ?? String(caught);
				break;
			}
			let failure: EngineError | undefined;
			if (every || attempts === 1) {
				const heard = new Promise<EngineError>((resolve) => engine.onFailure(resolve));
				// The test's worker sends its fault after it answers this capture.
				void engine.capture().catch(() => {});
				try {
					failure = await Promise.race([
						heard,
						new Promise<never>((_, reject) =>
							setTimeout(
								() => reject(new Error('the injected fault did not arrive')),
								FAULT_WAIT_MS,
							),
						),
					]);
				} catch (caught) {
					retryError = (caught as EngineError).code ?? String(caught);
					await engine.destroy();
					break;
				}
			}
			if (!failure) {
				// The retry drew, so the page keeps it.
				frames = await framesDrawn(engine);
				await engine.destroy();
				stopped = true;
				break;
			}
			await engine.destroy();
			codes.push(failure.code);
			messages.push(failure.message.split(' See ')[0] ?? failure.message);
			if (!mayRetry(failure.code, retried)) {
				stopped = true;
				break;
			}
			retried = true;
		}
		return { attempts, retried, codes, messages, frames, retryError, stopped, renderThread };
	}
	if (which === 'retry-e1438' || which === 'retry-e1424') {
		// A custom material's builds are the E1424 fault; the test blocks their download. The
		// E1438 fault is the test's worker script that reports another engine version.
		const source = new URL(sketch);
		if (which === 'retry-e1424') source.searchParams.set('fault', 'material');
		// The fix that ends each cause, which the page reports with the error.
		const fix =
			which === 'retry-e1424' ? 'rather than starting another engine' : 'node_modules/.vite';
		const codes: string[] = [];
		const messages: string[] = [];
		let attempts = 0;
		let retried = false;
		let engine: Engine | undefined;
		const note = (error: EngineError) => {
			codes.push(error.code);
			messages.push(error.message.split(' See ')[0] ?? error.message);
		};
		try {
			attempts++;
			engine = await started(source);
			const failure = await new Promise<EngineError>((resolve) => engine!.onFailure(resolve));
			note(await withFix(failure, fix));
		} catch (error) {
			note(await withFix(error as EngineError, fix));
		}
		// The same bounded rule as the E1404 case. These failures are deterministic, so the retry
		// stays off and the page reports the error and its fix instead.
		if (mayRetry(codes[0] ?? '', retried)) {
			retried = true;
			await engine?.destroy();
			engine = undefined;
			attempts++;
			try {
				engine = await started(source);
			} catch (error) {
				note(error as EngineError);
			}
		}
		await engine?.destroy();
		return { attempts, retried, codes, messages };
	}
	if (which === 'same-canvas') {
		const first = await started();
		const workersOfOne = liveWorkers();
		// Not waited for: the next start waits for it.
		void first.destroy();
		const pattern = params.get('pattern');
		if (pattern === 'abort') {
			const controller = new AbortController();
			const cancelled = started(sketch, controller.signal).catch((error) => String(error));
			controller.abort(new Error('cancelled by the cleanup'));
			await cancelled;
		} else {
			const destroyed = createEngine({ canvas, sketch }).then((engine) => engine.destroy());
			void destroyed;
		}
		const second = await started();
		progress('second engine started');
		const frames = await framesDrawn(second);
		const workersOfSecond = liveWorkers();
		await second.destroy();
		const workersAfter = liveWorkers();
		// A canvas that leaves the page takes the worker that kept it along.
		canvas.remove();
		await new Promise((resolve) => setTimeout(resolve, 0));
		const workersAfterRemoval = liveWorkers();
		document.body.prepend(canvas);
		const reuse = await createEngine({ canvas, sketch }).then(
			(engine) => engine.destroy().then(() => 'started'),
			(error: EngineError) => error.code,
		);
		return { workersOfOne, workersOfSecond, frames, workersAfter, workersAfterRemoval, reuse };
	}
	if (which === 'two-live') {
		const first = await started();
		const code = await createEngine({ canvas, sketch }).then(
			() => 'started',
			(error: EngineError) => error.code,
		);
		const frames = await framesDrawn(first);
		await first.destroy();
		return { code, frames };
	}
	if (which === 'setup-retry') {
		const failing = new URL('./sketches/failing-setup-sketch.ts', import.meta.url);
		const firstError = await createEngine({ canvas, sketch: failing }).then(
			async (engine) => {
				await engine.destroy();
				return 'the start whose setup throws resolved';
			},
			(error: EngineError) => error.message,
		);
		const retry = await started();
		const frames = await framesDrawn(retry);
		await retry.destroy();
		return { firstError, frames };
	}
	if (which === 'slow-stop') {
		const first = await started();
		const stopping = performance.now();
		await first.destroy();
		const stopMs = performance.now() - stopping;
		const second = await started();
		const frames = await framesDrawn(second);
		await second.destroy();
		return { stopMs, frames };
	}
	if (which === 'silent-stop') {
		const first = await started();
		const startedAt = performance.now();
		const outcome = (engine: Promise<Engine>) =>
			engine.then(
				async (engine) => {
					await engine.destroy();
					return 'started';
				},
				(error: EngineError) => error.message,
			);
		const stopping = first.destroy().then(() => performance.now() - startedAt);
		const waiting = outcome(createEngine({ canvas, sketch })).then((message) => ({
			message,
			ms: performance.now() - startedAt,
		}));
		const stopMs = await stopping;
		const waited = await waiting;
		const later = await outcome(createEngine({ canvas, sketch }));
		return { stopMs, waitedMs: waited.ms, waiting: waited.message, later };
	}
	if (which === 'after-destroy') {
		const first = await started();
		const left = (globalThis as { __failuresSketch?: FailuresSketch }).__failuresSketch;
		if (!left) throw new Error('the sketch did not run on the page');
		await first.destroy();
		const box = () => left.context.geometry.box();
		const afterDestroy = codeOf(box);
		const second = await started();
		const whileAnotherRuns = codeOf(box);
		const frames = await framesDrawn(second);
		await second.destroy();
		return { afterDestroy, whileAnotherRuns, destroyed: left.destroyed, frames };
	}
	if (which === 'named-work') return namedWork(params.get('work'));
	if (which === 'held-work') return heldWork();
	throw new Error(`unknown case ${which}`);
});
