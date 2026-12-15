// A job worker: runs the engine core's parallel loops over scene data, and the tasks of the
// on-demand loader, such as the KTX2 transcoder. It loads the core with the shared memory,
// reports that it is ready, and waits until the sketch thread has created the job system, without
// blocking where the browser has Atomics.waitAsync. Then it serves the job system until the engine
// stops, and reports that it has stopped. Serving blocks this worker's thread, which a job worker
// may do; the sketch worker never blocks. When the loader sends it a task, the core lets it leave
// the job system between frame jobs. It runs its tasks, then serves the job system again. While
// the page measures its memory, the core lets an idle worker leave too: the worker waits for the
// next frame job without blocking, so its thread runs the browser's measurement. A failure
// after the start ends the worker's part in the job system and reaches the page as a failure of
// the running engine.

import { messageOf } from '../errors/message';
import { setTimeout } from '../host/services/timers';
import { controlViews, Slot } from '../shared/control';
import { type CoreGlue, JOB_LOOP_STOPPED, JOB_LOOP_YIELDED } from '../shared/core';
import { MemoryViews } from '../shared/memory-views';
import { VERSION } from '../shared/version';
import { waitAsync } from '../shared/wake';
import {
	type JobWorkerInit,
	replyToPage,
	startSteps,
	startWorker,
	startWorkerCore,
} from './protocol';
import { serveTasks, type TaskServer } from './tasks';

const step = startSteps('job');

startWorker('job', step, async (event: MessageEvent<JobWorkerInit>) => {
	const message = event.data;
	let core: CoreGlue | undefined;
	try {
		const glue = (await startWorkerCore(message, step)).glue;
		core = glue;
		const { index } = message;
		const views = message.memory ? new MemoryViews(message.memory) : undefined;
		const tasks = serveTasks(message.taskPort, () => glue.jobWorkerCallDone(index));
		replyToPage({
			type: 'ready',
			role: 'job',
			index,
			threaded: glue.isThreadedBuild(),
			scriptVersion: VERSION,
			version: glue.engineVersion(),
		});
		const { slots } = controlViews(message.control);
		while (Atomics.load(slots, Slot.JobsReady) === 0 && Atomics.load(slots, Slot.Running) !== 0) {
			// Where the threads wake each other with messages, this worker blocks until the job system
			// exists: nothing sends it a wake message, and a job worker may block.
			if (message.wakeByMessage) Atomics.wait(slots, Slot.JobsReady, 0);
			else {
				const change = waitAsync(slots, Slot.JobsReady, 0);
				if (change) await change;
			}
		}
		if (Atomics.load(slots, Slot.Running) !== 0) {
			Atomics.add(slots, Slot.JobsServing, 1);
			try {
				await serveJobs(glue, index, views, tasks);
			} finally {
				Atomics.sub(slots, Slot.JobsServing, 1);
			}
		}
		replyToPage({ type: 'stopped', role: 'job', index });
	} catch (e) {
		if (!core) {
			replyToPage({ type: 'error', role: 'job', message: messageOf(e) });
			return;
		}
		// A failure inside the job system, such as a trap in the core, leaves the chunk this worker
		// held unfinished. Counting it lets the sketch thread's wait end, so the thread fails too
		// instead of waiting for good, which would hang the page when the sketch runs there.
		try {
			core.jobWorkerFailed(message.index);
		} catch {
			// The core could not count the chunk; the page still hears of the failure.
		}
		replyToPage({ type: 'fault', role: 'job', index: message.index, message: messageOf(e) });
	}
});

/**
 * Serves the job system until the engine stops, and runs the loader's tasks whenever the core lets
 * this worker leave it. The loop is a function of its own because the browser optimizes it while
 * it runs. Code optimized for the whole start handler would also check the hidden classes of the
 * objects that the start read once and let go, and a full garbage collection that frees one of
 * those classes would throw the loop's code away.
 */
async function serveJobs(
	glue: CoreGlue,
	index: number,
	views: MemoryViews | undefined,
	tasks: TaskServer,
): Promise<void> {
	for (;;) {
		const exit = glue.jobWorkerLoop(index);
		if (exit === JOB_LOOP_STOPPED) return;
		if (exit === JOB_LOOP_YIELDED) await nextFrameJob(views, glue.jobsWakeAddress());
		else await tasks.whenIdle(() => glue.jobWorkerCalls(index) === 0);
	}
}

/**
 * The longest that a job worker that left the job system for the page's measurement waits for the
 * next frame job or background task before it looks again. New work wakes it sooner: while the
 * page measures, the core wakes the wake word's waiters for every frame job and background task.
 * The sketch thread runs every chunk that no worker takes, so no frame waits for it. Each return
 * to the job system runs at most one background task, so tasks already queued run one per wait.
 */
const YIELD_WAIT_MS = 4;

/**
 * Waits, without blocking the thread, until the job system's wake word changes or a moment has
 * passed. The thread runs its tasks meanwhile, the browser's measurement among them.
 */
function nextFrameJob(views: MemoryViews | undefined, wake: number): Promise<unknown> {
	if (!views || wake === 0 || typeof Atomics.waitAsync !== 'function') {
		return new Promise((resolve) => setTimeout(() => resolve(undefined), YIELD_WAIT_MS));
	}
	// Return the wait itself, so no suspended function keeps this view across a memory growth.
	const words = views.i32(wake, 1);
	return waitAsync(words, 0, Atomics.load(words, 0), YIELD_WAIT_MS) ?? Promise.resolve();
}
