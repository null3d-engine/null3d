// How the page routes a worker's replies once the worker has started: a failure that the worker
// reports, or that ends it, reaches the page's failure handler, and a stop waits for the worker's
// answer. A request that the worker never answers fails once its wait has taken longer than the
// limit, so that a thread that stopped taking messages gives the page a named error.
import { beforeEach, expect, spyOn, test } from 'bun:test';
import { otherVersion } from '../../../../tests/lib/other-version.ts';
import type { EngineError } from '../errors/engine-error';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import {
	missingVariantWarning,
	receiveMissingVariants,
	reportMissingVariant,
} from '../gpu/variants';
import { refusalText } from '../render/loss';
import { BUILD_WAIT_LIMIT_MS } from '../render/scene-renderer';
import { Slot } from '../shared/control';
import { SETUP_STARTED } from '../shared/texture-progress';
import { VERSION } from '../shared/version';
import { heardBytes, RETRY_REPLY_MS, SLOW_LOAD_MS } from '../shared/worker-start';
import { relayMissingVariants, type WorkerReply } from '../workers/protocol';
import { EngineWorker, resetMissingWords, routeJobReady, WORKER_REPLY_LIMIT_MS } from './engine';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** A stand-in for a Worker that the test answers for. */
function fakeWorker() {
	const sent: unknown[] = [];
	class FakeWorker extends EventTarget {
		onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null;
		postMessage(message: unknown): void {
			sent.push(message);
		}
		terminate(): void {}
	}
	const worker = new FakeWorker();
	const reply = (data: WorkerReply) => worker.onmessage?.({ data } as MessageEvent<WorkerReply>);
	/** Fires the error event that a browser sends for a script that did not load: no message. */
	const loadFailure = () => worker.dispatchEvent(new Event('error'));
	/** Fires the error event of a worker that threw, with the browser's message. */
	const threw = (message: string) => {
		const event = new Event('error');
		Object.defineProperty(event, 'message', { value: message });
		worker.dispatchEvent(event);
	};
	return {
		worker: worker as unknown as Worker,
		reply,
		sent,
		raw: worker,
		loadFailure,
		threw,
	};
}

/** Holds the clock that the code reads, so that a test passes time by hand. */
function heldClock() {
	// Whole milliseconds keep the sums exact, so that a wait ends on its last millisecond.
	const start = Math.ceil(performance.now());
	let passed = 0;
	const spy = spyOn(performance, 'now').mockImplementation(() => start + passed);
	// The page keeps the time of the last byte, which an earlier test may have moved ahead.
	heardBytes();
	return {
		pass: (ms: number) => {
			passed += ms;
		},
		restore: () => spy.mockRestore(),
	};
}

/**
 * Holds the timers that the code arms, so that a test fires each one by hand instead of waiting for
 * its delay. The clock is the code's own `setTimeout`, which it reads from the global at each call.
 */
function heldTimers() {
	const armed = new Map<number, () => void>();
	const cleared: number[] = [];
	let next = 0;
	const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
	globalThis.setTimeout = ((handler: () => void) => {
		armed.set(++next, handler);
		return next;
	}) as unknown as typeof setTimeout;
	globalThis.clearTimeout = ((id: number) => {
		cleared.push(id);
		armed.delete(id);
	}) as unknown as typeof clearTimeout;
	return {
		/** The number of timers that are still armed. */
		armed: () => armed.size,
		cleared,
		/** Fires each armed timer once, as its delay passing would. */
		fire: () => {
			for (const [id, handler] of [...armed]) {
				armed.delete(id);
				handler();
			}
		},
		restore: () => {
			globalThis.setTimeout = real.setTimeout;
			globalThis.clearTimeout = real.clearTimeout;
		},
	};
}

/** The address that each test's worker runs, which a failure names. */
const SCRIPT = 'http://localhost/null3d/render-worker.ts';

/** A page whose visibility a test sets, or undefined on a thread that has no document. */
const page = globalThis as { document?: { visibilityState: string } };

/** An engine worker whose failures the test collects, started with a ready reply. */
async function started(
	role = 'job 3',
	events: { shaderRefused?: (error: EngineError) => void } = {},
) {
	const fake = fakeWorker();
	const failures: [EngineError, boolean | undefined][] = [];
	const engineWorker = new EngineWorker(fake.worker, role, SCRIPT, {
		sketchMessage: () => {},
		sketchError: () => {},
		failure: (error, endsStart) => failures.push([error, endsStart]),
		quality: () => {},
		gpuLost: () => {},
		gpuChange: () => {},
		stats: () => {},
		labelSlot: () => {},
		jobsWanted: () => {},
		...events,
	});
	fake.reply({
		type: 'ready',
		role: 'job',
		index: 3,
		threaded: true,
		scriptVersion: VERSION,
		version: VERSION,
	});
	await engineWorker.ready();
	return { ...fake, engineWorker, failures };
}

/** An engine worker that has not answered its start yet, with the failures that it reports. */
function unstarted(role = 'render') {
	const fake = fakeWorker();
	const failures: [EngineError, boolean | undefined][] = [];
	const engineWorker = new EngineWorker(fake.worker, role, SCRIPT, {
		sketchMessage: () => {},
		sketchError: () => {},
		failure: (error, endsStart) => failures.push([error, endsStart]),
		quality: () => {},
		gpuLost: () => {},
		gpuChange: () => {},
		stats: () => {},
		labelSlot: () => {},
		jobsWanted: () => {},
	});
	return { ...fake, engineWorker, failures };
}

test('a worker script of another engine version fails the start with E1438', async () => {
	const { reply, engineWorker, failures } = unstarted();
	const other = otherVersion(VERSION);
	// The core matches the page, and only the worker's own script is old.
	reply({
		type: 'ready',
		role: 'render',
		threaded: true,
		scriptVersion: other,
		version: VERSION,
	});
	let error: EngineError | undefined;
	await engineWorker.ready().catch((caught: EngineError) => {
		error = caught;
	});
	expect(error?.code).toBe('E1438');
	expect(error?.message).toStartWith(
		`E1438: the render worker runs null3D ${other}, and this page runs null3D ${VERSION}. `,
	);
	expect(error?.message).toContain('node_modules/.vite');
	expect(error?.message).toContain('node_modules/.cache/null3d-shaders');
	// The start rejects with the error, so the failure handler does not report it twice.
	expect(failures).toHaveLength(0);
});

test('a core of another engine version fails the start with E1438', async () => {
	const { reply, engineWorker } = unstarted('sketch');
	const other = otherVersion(VERSION);
	reply({
		type: 'ready',
		role: 'sketch',
		threaded: true,
		scriptVersion: VERSION,
		version: other,
	});
	let error: EngineError | undefined;
	await engineWorker.ready().catch((caught: EngineError) => {
		error = caught;
	});
	expect(error?.code).toBe('E1438');
	expect(error?.message).toStartWith(
		`E1438: the sketch worker's core runs null3D ${other}, and this page runs null3D ${VERSION}. `,
	);
});

test('a ready reply with no script version fails the start with E1438', async () => {
	const { reply, engineWorker } = unstarted();
	// A worker from an older build sends no script version, even beside the page's core.
	reply({ type: 'ready', role: 'render', threaded: true, version: VERSION });
	let error: EngineError | undefined;
	await engineWorker.ready().catch((caught: EngineError) => {
		error = caught;
	});
	expect(error?.code).toBe('E1438');
	expect(error?.message).toStartWith(
		`E1438: the render worker runs an older engine build that reports no version, and this page runs null3D ${VERSION}. `,
	);
});

test('a job worker of another build ends the start once, through the failure handler', async () => {
	const fake = fakeWorker();
	const failures: [EngineError, boolean | undefined, boolean | undefined][] = [];
	const events = {
		sketchMessage: () => {},
		sketchError: () => {},
		failure: (error: EngineError, endsStart?: boolean, endsHold?: boolean) =>
			failures.push([error, endsStart, endsHold]),
		quality: () => {},
		gpuLost: () => {},
		gpuChange: () => {},
		stats: () => {},
		labelSlot: () => {},
		jobsWanted: () => {},
	};
	const job = new EngineWorker(fake.worker, 'job 0', SCRIPT, events);
	const slots = new Int32Array(65);
	Atomics.store(slots, Slot.Running, 1);
	let started = 0;
	routeJobReady(0, job, slots, events, () => started++);
	const other = otherVersion(VERSION);
	fake.reply({
		type: 'ready',
		role: 'job',
		index: 0,
		threaded: true,
		scriptVersion: other,
		version: VERSION,
	});
	await job.ready().catch(() => {});
	await new Promise((resolve) => setTimeout(resolve, 0));
	// The worker is not heard as started, and the page hears its failure once, ending the start.
	expect(started).toBe(0);
	expect(failures.map(([error, endsStart, endsHold]) => [error.code, endsStart, endsHold])).toEqual(
		[['E1438', true, false]],
	);
});

test('a job worker that fails after its start reaches the failure handler as E1404', async () => {
	const { reply, failures, engineWorker } = await started();
	reply({ type: 'fault', role: 'job', index: 3, message: 'RuntimeError: unreachable' });
	expect(failures.map(([error]) => error.code)).toEqual(['E1404']);
	expect(failures[0]?.[0].message).toContain('the job 3 worker failed: RuntimeError: unreachable.');
	// The failed worker left the job system, so a stop does not wait for it.
	await engineWorker.stopped();
});

test('an error reply after the start, with no request waiting, is reported too', async () => {
	const { reply, failures } = await started('render');
	reply({ type: 'error', role: 'render', message: 'out of memory' });
	expect(failures.map(([error]) => error.code)).toEqual(['E1404']);
});

test('a refused shader of the engine reaches the page as a refusal and as a failure', async () => {
	const refusals: EngineError[] = [];
	const { reply, failures } = await started('render', {
		shaderRefused: (error) => refusals.push(error),
	});
	const message = refusalText('engine template mesh lit', 'S0032');
	reply({ type: 'gpu-error', role: 'render', kind: 'pipeline', message });
	expect(refusals).toEqual([]);
	reply({ type: 'gpu-error', role: 'render', kind: 'shader', message });
	expect(refusals.map(({ code }) => code)).toEqual(['E1307']);
	expect(failures.map(([error, ends]) => [error.code, ends])).toEqual([
		['E1307', false],
		['E1307', false],
	]);
});

test('a GPU error is reported with its code, and does not end the start', async () => {
	const { reply, failures } = await started('render');
	reply({ type: 'gpu-error', role: 'render', kind: 'memory', message: 'no room' });
	reply({ type: 'gpu-error', role: 'render', kind: 'rejected', message: 'too large' });
	reply({
		type: 'gpu-error',
		role: 'render',
		kind: 'pipeline',
		message: refusalText('custom material 135', 'CreateGraphicsPipelines failed\n    at Check'),
	});
	expect(failures.map(([error, ends]) => [error.code, ends])).toEqual([
		['E1304', false],
		['E1305', false],
		['E1307', false],
	]);
	expect(failures[1]?.[0].message).toContain(
		"the render worker's GPU rejected a command: too large.",
	);
	expect(failures[2]?.[0].message).toStartWith(
		"E1307: the render worker's GPU driver could not build the pipeline of custom material 135, so the objects that draw with it are missing. It failed twice, the second time alone: CreateGraphicsPipelines failed. ",
	);
});

test('a stop waits for the answer, and a clean answer lets the worker start again', async () => {
	const { reply, engineWorker, sent } = await started('render');
	const answered = engineWorker.stopDrawing();
	expect(sent).toEqual([{ type: 'stop-drawing' }]);
	expect(engineWorker.cleanStop).toBe(false);
	reply({ type: 'stopped', role: 'render' });
	await answered;
	expect(engineWorker.cleanStop).toBe(true);
});

test('a worker that ends with an error event is reported once it had started', async () => {
	const { threw, failures, engineWorker } = await started('sketch');
	const answered = engineWorker.stopDrawing();
	threw('boom');
	await answered;
	expect(engineWorker.cleanStop).toBe(false);
	expect(failures.map(([error]) => error.code)).toEqual(['E1404']);
});

test('a stop of a worker that failed before it settles at once, and is not clean', async () => {
	const { threw, engineWorker } = await started('render');
	threw('boom');
	await engineWorker.stopDrawing();
	expect(engineWorker.cleanStop).toBe(false);
});

/** True once `work` settled, after the promise jobs that are queued now have run. */
async function settledYet(work: Promise<unknown>): Promise<boolean> {
	let settled = false;
	void work.then(() => {
		settled = true;
	});
	await new Promise((resolve) => setTimeout(resolve, 0));
	return settled;
}

test('a stop of a worker whose start replied with an error waits for its answer, which is clean', async () => {
	const { reply, engineWorker } = unstarted('render');
	reply({ type: 'error', role: 'render', message: 'the shaders did not download' });
	await expect(engineWorker.ready()).rejects.toThrow('the shaders did not download');
	const answered = engineWorker.stopDrawing();
	expect(await settledYet(answered)).toBe(false);
	reply({ type: 'stopped', role: 'render' });
	await answered;
	expect(engineWorker.cleanStop).toBe(true);
});

test('a stop of a worker whose frame loop failed waits for its answer, which is clean', async () => {
	const { reply, engineWorker, failures } = await started('sketch');
	reply({ type: 'fault', role: 'sketch', message: 'setup threw' });
	expect(failures).toHaveLength(1);
	const answered = engineWorker.stopDrawing();
	expect(await settledYet(answered)).toBe(false);
	reply({ type: 'stopped', role: 'sketch' });
	await answered;
	expect(engineWorker.cleanStop).toBe(true);
});

test('a request that the worker never answers fails once its wait has passed the limit', async () => {
	const { engineWorker, sent } = await started('render');
	const timers = heldTimers();
	try {
		const answer = engineWorker.capture(false);
		expect(sent).toMatchObject([{ type: 'capture', image: false }]);
		expect(timers.armed()).toBe(1);
		timers.fire();
		await expect(answer).rejects.toThrow(
			`the render worker did not answer the capture within ${WORKER_REPLY_LIMIT_MS / 1000} s`,
		);
	} finally {
		timers.restore();
	}
});

test('an answer resolves the request and takes the wait down with it', async () => {
	const { engineWorker, reply, sent } = await started('render');
	const timers = heldTimers();
	try {
		const answer = engineWorker.capture(false);
		const { id } = sent[0] as { id: number };
		reply({ type: 'captured', id, width: 2, height: 2, pixels: new Uint8Array(16), frame: 1 });
		await expect(answer).resolves.toMatchObject({ type: 'captured', width: 2 });
		expect(timers.cleared).toHaveLength(1);
		// The wait is gone, so nothing is left to fire.
		expect(timers.armed()).toBe(0);
		timers.fire();
		await expect(answer).resolves.toMatchObject({ type: 'captured' });
	} finally {
		timers.restore();
	}
});

test('two captures at once each get their own answer, whichever ends first', async () => {
	const { engineWorker, reply, sent } = await started('render');
	const image = engineWorker.capture(true);
	const pixels = engineWorker.capture(false);
	const [first, second] = sent as { id: number }[];
	const frame = { width: 2, height: 2, pixels: new Uint8Array(16), frame: 1 };
	reply({ type: 'captured', id: second?.id as number, ...frame });
	reply({ type: 'captured-image', id: first?.id as number, image: new Blob() });
	await expect(pixels).resolves.toMatchObject({ type: 'captured' });
	await expect(image).resolves.toMatchObject({ type: 'captured-image' });
});

test('a capture that waits fails once the page lets go of the worker', async () => {
	const { engineWorker } = await started('render');
	const timers = heldTimers();
	try {
		const answer = engineWorker.capture(false).then(
			() => 'captured',
			(error: Error) => error.message,
		);
		engineWorker.detach();
		await Promise.resolve();
		expect(await Promise.race([answer, Promise.resolve('waiting')])).toBe('the engine stopped');
	} finally {
		timers.restore();
	}
});

test('a worker that crashes fails every capture that waits', async () => {
	const { threw, engineWorker, failures } = await started('render');
	const settled = Promise.allSettled([engineWorker.capture(true), engineWorker.capture(false)]);
	threw('boom');
	expect(await settledYet(settled)).toBe(true);
	for (const result of await settled) {
		expect(result.status).toBe('rejected');
		// The worker had started, so the capture hears of the crash and not of a failed start.
		expect((result as PromiseRejectedResult).reason).toBe(failures[0]?.[0]);
	}
	expect(failures).toHaveLength(1);
	expect(failures[0]?.[0].code).toBe('E1404');
	expect(failures[0]?.[0].message).toContain('the render worker failed: boom');
});

test('an answer for the engine before reaches no capture of the engine that has the worker now', async () => {
	const before = await started('render');
	const gone = before.engineWorker.capture(false).catch(() => {});
	before.engineWorker.detach();
	await gone;
	const now = await started('render');
	const answer = now.engineWorker.capture(false);
	const [old, mine] = [before.sent[0], now.sent[0]] as { id: number }[];
	now.reply({ type: 'capture-failed', id: old?.id as number, message: 'the engine stopped' });
	const frame = { width: 2, height: 2, pixels: new Uint8Array(16), frame: 1 };
	now.reply({ type: 'captured', id: mine?.id as number, ...frame });
	await expect(answer).resolves.toMatchObject({ type: 'captured' });
});

test('a wait on a hidden page starts over, since a hidden page draws no frames', async () => {
	const { engineWorker } = await started('render');
	const timers = heldTimers();
	const was = page.document;
	try {
		page.document = { visibilityState: 'hidden' };
		const answer = engineWorker.capture(false);
		const settled = answer.then(
			() => 'resolved',
			(error: Error) => error.message,
		);
		timers.fire();
		expect(await Promise.race([settled, Promise.resolve('waiting')])).toBe('waiting');
		// The wait started over, so the page has as long again to show.
		expect(timers.armed()).toBe(1);
		page.document = { visibilityState: 'visible' };
		timers.fire();
		await expect(answer).rejects.toThrow('did not answer the capture within');
	} finally {
		timers.restore();
		if (was === undefined) delete page.document;
		else page.document = was;
	}
});

test("the wait's limit sits above the time that a frame's pipelines may take", () => {
	// A capture waits inside the worker for the frame's pipelines, up to that limit, before it reads
	// the frame back and encodes it.
	expect(WORKER_REPLY_LIMIT_MS).toBeGreaterThanOrEqual(2 * BUILD_WAIT_LIMIT_MS);
});

/** The events of an engine worker that a test gives no handlers of its own. */
function unwatched() {
	const failures: EngineError[] = [];
	/** Each worker that the engine started a second copy of, with its script's address. */
	const restarts: [string, string][] = [];
	return {
		failures,
		restarts,
		events: {
			sketchMessage: () => {},
			sketchError: () => {},
			failure: (error: EngineError) => failures.push(error),
			quality: () => {},
			gpuLost: () => {},
			gpuChange: () => {},
			stats: () => {},
			labelSlot: () => {},
			jobsWanted: () => {},
			workerRestart: (role: string, script: string) => restarts.push([role, script]),
		},
	};
}

test('a worker whose script did not load gets one more copy, and the messages held for it', async () => {
	const first = fakeWorker();
	const second = fakeWorker();
	const { events, failures, restarts } = unwatched();
	const engineWorker = new EngineWorker(
		first.worker,
		'render',
		SCRIPT,
		events,
		() => second.worker,
	);
	// No message reaches a worker that has not run its script: it could not take one.
	engineWorker.send({ type: 'init', core: 'core' });
	expect(first.sent).toEqual([]);
	// Firefox sends the failure of a script that did not load as a plain event with no message,
	// which reaches a listener but not the `onerror` property in every browser.
	first.loadFailure();
	expect(failures).toEqual([]);
	// The page can see that the engine recovered, and which worker it started again.
	expect(restarts).toEqual([['render', SCRIPT]]);
	// The copy takes the held message once its script has run, and the start goes on.
	second.reply({ type: 'progress', role: 'render', step: 'loaded' });
	expect(second.sent).toEqual([{ type: 'init', core: 'core' }]);
	second.reply({
		type: 'ready',
		role: 'render',
		threaded: true,
		scriptVersion: VERSION,
		version: VERSION,
	});
	await expect(engineWorker.ready()).resolves.toMatchObject({ type: 'ready' });
});

test('the copy starts before the failed worker stops', () => {
	const first = fakeWorker();
	const second = fakeWorker();
	const order: string[] = [];
	const { events } = unwatched();
	const engineWorker = new EngineWorker(first.worker, 'render', SCRIPT, events, () => {
		order.push('copy');
		return second.worker;
	});
	first.raw.terminate = () => order.push('stop');
	first.loadFailure();
	// A browser can keep a stopped module worker's failed script load, and a copy started after
	// the stop then waits for a script that never arrives.
	expect(order).toEqual(['copy', 'stop']);
	// The copy still takes the message held for the worker that it replaced.
	engineWorker.send({ type: 'init', core: 'core' });
	expect(second.sent).toEqual([]);
	second.reply({ type: 'progress', role: 'render', step: 'loaded' });
	expect(second.sent).toEqual([{ type: 'init', core: 'core' }]);
});

test('a copy that sends nothing fails the start with E1405, naming its script', async () => {
	const timers = heldTimers();
	const clock = heldClock();
	try {
		const first = fakeWorker();
		const second = fakeWorker();
		const { events, failures } = unwatched();
		const engineWorker = new EngineWorker(
			first.worker,
			'render',
			SCRIPT,
			events,
			() => second.worker,
		);
		first.loadFailure();
		// The wait for the copy's first reply is armed while nothing else fails the start.
		expect(timers.armed()).toBe(1);
		clock.pass(RETRY_REPLY_MS);
		timers.fire();
		await expect(engineWorker.ready()).rejects.toThrow(
			`the render worker did not start: its script at ${SCRIPT}, or a file that it imports, did not load, and a second copy sent nothing within ${RETRY_REPLY_MS / 1000} s.`,
		);
		const error = await engineWorker.ready().then(
			() => undefined,
			(reason: EngineError) => reason,
		);
		expect(error?.code).toBe('E1405');
		expect(failures).toEqual([]);
		// The copy that never ran never answers a stop either, so the stop settles at once.
		await engineWorker.stopDrawing();
		expect(engineWorker.cleanStop).toBe(false);
	} finally {
		clock.restore();
		timers.restore();
	}
});

test("a copy's wait starts over while the core's bytes arrive", async () => {
	const timers = heldTimers();
	const clock = heldClock();
	try {
		const first = fakeWorker();
		const second = fakeWorker();
		const { events } = unwatched();
		const engineWorker = new EngineWorker(
			first.worker,
			'render',
			SCRIPT,
			events,
			() => second.worker,
		);
		const settled = engineWorker.ready().then(
			() => 'ready',
			(error: Error) => error.message,
		);
		first.loadFailure();
		clock.pass(RETRY_REPLY_MS / 2);
		heardBytes();
		clock.pass(RETRY_REPLY_MS / 2);
		timers.fire();
		expect(await Promise.race([settled, Promise.resolve('waiting')])).toBe('waiting');
		expect(timers.armed()).toBe(1);
		// The wait counts from the last byte, not from the check before: the line or the copy is dead.
		clock.pass(RETRY_REPLY_MS / 2);
		timers.fire();
		expect(await settled).toContain('a second copy sent nothing within');
	} finally {
		clock.restore();
		timers.restore();
	}
});

test('a copy that a slow line kept from loading gets a further copy, and one that was refused gets none', async () => {
	const clock = heldClock();
	try {
		const copies = [fakeWorker(), fakeWorker(), fakeWorker(), fakeWorker()];
		let started = 0;
		const { events, restarts } = unwatched();
		const next = () => copies[++started]?.worker as Worker;
		const engineWorker = new EngineWorker(
			copies[0]?.worker as Worker,
			'render',
			SCRIPT,
			events,
			next,
		);
		copies[0]?.loadFailure();
		// The copy waits as long as a slow line needs, while the core's bytes arrive.
		clock.pass(SLOW_LOAD_MS);
		heardBytes();
		copies[1]?.loadFailure();
		expect(started).toBe(2);
		// The page hears once that a worker did not load, not once for each copy.
		expect(restarts).toEqual([['render', SCRIPT]]);
		// The next one fails at once: the server refused it.
		heardBytes();
		copies[2]?.loadFailure();
		expect(started).toBe(2);
		await expect(engineWorker.ready()).rejects.toThrow('and a second copy failed too.');
	} finally {
		clock.restore();
	}
});

test("a silent copy has longer than Safari's own limit of a minute, and 90 seconds at most", async () => {
	const timers = heldTimers();
	const clock = heldClock();
	try {
		const first = fakeWorker();
		const second = fakeWorker();
		const { events } = unwatched();
		const engineWorker = new EngineWorker(
			first.worker,
			'render',
			SCRIPT,
			events,
			() => second.worker,
		);
		const settled = engineWorker.ready().then(
			() => 'ready',
			(error: Error) => error.message,
		);
		first.loadFailure();
		clock.pass(89_000);
		timers.fire();
		expect(await Promise.race([settled, Promise.resolve('waiting')])).toBe('waiting');
		clock.pass(1000);
		timers.fire();
		expect(await settled).toContain('a second copy sent nothing within 90 s');
	} finally {
		clock.restore();
		timers.restore();
	}
});

test('a stop does not wait for a copy whose script has not run', async () => {
	const first = fakeWorker();
	const second = fakeWorker();
	const { events } = unwatched();
	const engineWorker = new EngineWorker(
		first.worker,
		'render',
		SCRIPT,
		events,
		() => second.worker,
	);
	void engineWorker.ready().catch(() => {});
	// A first worker still loads: it answers once its script runs, so its canvas stays usable.
	expect(await settledYet(engineWorker.stopDrawing())).toBe(false);
	first.loadFailure();
	expect(await settledYet(engineWorker.stopDrawing())).toBe(true);
	expect(engineWorker.cleanStop).toBe(false);
	engineWorker.terminate();
});

test('a load failure that arrives after the worker was stopped starts no copy', () => {
	const first = fakeWorker();
	const { events, failures, restarts } = unwatched();
	let copies = 0;
	const engineWorker = new EngineWorker(first.worker, 'render', SCRIPT, events, () => {
		copies++;
		return fakeWorker().worker;
	});
	void engineWorker.ready().catch(() => {});
	engineWorker.terminate();
	first.loadFailure();
	expect(copies).toBe(0);
	expect(restarts).toEqual([]);
	expect(failures).toEqual([]);
});

test('a reply from the copy ends the wait for it', () => {
	const timers = heldTimers();
	try {
		const first = fakeWorker();
		const second = fakeWorker();
		const { events } = unwatched();
		const engineWorker = new EngineWorker(
			first.worker,
			'render',
			SCRIPT,
			events,
			() => second.worker,
		);
		first.loadFailure();
		expect(timers.armed()).toBe(1);
		second.reply({ type: 'progress', role: 'render', step: 'loaded' });
		expect(timers.armed()).toBe(0);
		expect(engineWorker.handle).toBe(second.worker);
	} finally {
		timers.restore();
	}
});

test('a worker whose script does not load twice fails the start with E1405, naming its script', async () => {
	const first = fakeWorker();
	const second = fakeWorker();
	const { events, failures, restarts } = unwatched();
	const engineWorker = new EngineWorker(
		first.worker,
		'render',
		SCRIPT,
		events,
		() => second.worker,
	);
	first.loadFailure();
	second.loadFailure();
	expect(restarts).toEqual([['render', SCRIPT]]);
	await expect(engineWorker.ready()).rejects.toThrow(
		`the render worker did not start: its script at ${SCRIPT}, or a file that it imports, did not load, and a second copy failed too.`,
	);
	const error = await engineWorker.ready().then(
		() => undefined,
		(reason: EngineError) => reason,
	);
	expect(error?.code).toBe('E1405');
	expect(failures).toEqual([]);
});

test('a failure that the engine already named is reported without a second copy', async () => {
	const first = fakeWorker();
	const { events, restarts } = unwatched();
	let copies = 0;
	const engineWorker = new EngineWorker(first.worker, 'sketch', SCRIPT, events, () => {
		copies++;
		return fakeWorker().worker;
	});
	first.threw(
		"E1422: the page's Content-Security-Policy blocks the sketch worker: its worker-src does not allow the script.",
	);
	await expect(engineWorker.ready()).rejects.toThrow('E1422');
	expect(copies).toBe(0);
	expect(restarts).toEqual([]);
});

test('a worker that fails after its script ran is not started again', async () => {
	const fake = fakeWorker();
	const { events } = unwatched();
	let copies = 0;
	const engineWorker = new EngineWorker(fake.worker, 'sketch', SCRIPT, events, () => {
		copies++;
		return fakeWorker().worker;
	});
	fake.reply({ type: 'progress', role: 'sketch', step: 'loaded' });
	fake.threw('boom');
	await expect(engineWorker.ready()).rejects.toThrow('boom');
	expect(copies).toBe(0);
});

test('a worker that ran its script keeps the messages that follow', async () => {
	const fake = fakeWorker();
	const { events } = unwatched();
	const engineWorker = new EngineWorker(fake.worker, 'render', SCRIPT, events, () => fake.worker);
	fake.reply({ type: 'progress', role: 'render', step: 'loaded' });
	engineWorker.send({ type: 'capture' });
	expect(fake.sent).toEqual([{ type: 'capture' }]);
});

test("the page hears that the sketch's setup begins", () => {
	const fake = fakeWorker();
	let started = 0;
	const events = { ...unwatched().events, setupStarted: () => started++ };
	new EngineWorker(fake.worker, 'sketch', SCRIPT, events);
	fake.reply({ type: 'progress', role: 'sketch', step: 'sketch import started' });
	expect(started).toBe(0);
	fake.reply({ type: 'progress', role: 'sketch', step: SETUP_STARTED });
	expect(started).toBe(1);
});

test('a loop that fails before the worker is ready fails the start', async () => {
	const fake = fakeWorker();
	const failures: EngineError[] = [];
	const engineWorker = new EngineWorker(fake.worker, 'sketch', SCRIPT, {
		sketchMessage: () => {},
		sketchError: () => {},
		failure: (error) => failures.push(error),
		quality: () => {},
		gpuLost: () => {},
		gpuChange: () => {},
		stats: () => {},
		labelSlot: () => {},
		jobsWanted: () => {},
	});
	fake.reply({ type: 'fault', role: 'sketch', message: 'Unable to create texture' });
	await expect(engineWorker.ready()).rejects.toThrow('Unable to create texture');
	expect(failures).toEqual([]);
});

test('a lost GPU reaches the page with the thread, the reason and the facts', () => {
	const fake = fakeWorker();
	const lost: unknown[] = [];
	new EngineWorker(fake.worker, 'render', SCRIPT, {
		sketchMessage: () => {},
		sketchError: () => {},
		failure: () => {},
		quality: () => {},
		gpuLost: (...told) => lost.push(told),
		gpuChange: () => {},
		stats: () => {},
		labelSlot: () => {},
		jobsWanted: () => {},
	});
	const facts = { cause: 'too-heavy', losses: 2, milliseconds: 2030 } as const;
	fake.reply({ type: 'lost', role: 'render', reason: 'GPU hang', facts });
	expect(lost).toEqual([['the render worker', 'GPU hang', facts]]);
});

test("a worker's missing variants reach the console, once for each shader that takes the joints", () => {
	const { reply } = unstarted();
	const page = globalThis as { __null3dMissingWords?: number[]; postMessage?: unknown };
	const { postMessage } = page;
	page.postMessage = (message: WorkerReply) => reply(message);
	const warn = spyOn(console, 'warn').mockImplementation(() => {});
	resetMissingWords();
	try {
		for (const role of ['sketch', 'render'] as const) {
			relayMissingVariants(role);
			reportMissingVariant('custom material 40', 0x40, true);
			reportMissingVariant('custom material 41', 0x40, true);
			reportMissingVariant('custom material 41', 0x42, true);
			reportMissingVariant('engine template 7', 0x40);
			reportMissingVariant('engine template 8', 0x40);
		}
		const said = warn.mock.calls.map(([text]) => String(text));
		expect(said).toEqual([
			missingVariantWarning('custom material 40', 0x40, true),
			missingVariantWarning('custom material 41', 0x40, true),
			missingVariantWarning('engine template 7', 0x40, false),
		]);
		// The list for a production build's check holds every word, also one that adds no warning.
		expect(page.__null3dMissingWords).toEqual([0x40, 0x42]);
		// The next engine on the page starts a list of its own and warns again.
		resetMissingWords();
		expect(page.__null3dMissingWords).toEqual([]);
		reportMissingVariant('engine template 7', 0x40);
		reportMissingVariant('custom material 40', 0x42, true);
		expect(page.__null3dMissingWords).toEqual([0x40, 0x42]);
		expect(warn).toHaveBeenCalledTimes(5);
	} finally {
		warn.mockRestore();
		receiveMissingVariants();
		page.postMessage = postMessage;
		delete page.__null3dMissingWords;
	}
});
