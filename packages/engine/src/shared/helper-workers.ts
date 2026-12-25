// The helper workers that a thread's loaders start on first use, such as the glTF worker and the
// KTX2 transcoder. Each stays for later loads, so the sketch runner stops them when the engine on
// this thread stops: a page keeps its thread for the next engine, and a worker that keeps a canvas
// stays too. The list is the thread's, so the engine's stop also stops the helpers that the
// sketch's own copy of the engine started.

import { queueMicrotask } from '../host/services/timers';

/** The key of the thread's list on its global object. */
const STOPS = Symbol.for('null3d.helperWorkerStops');
/** The key of the thread's page-hosted flag on its global object. */
const HOSTED = Symbol.for('null3d.helperWorkersHosted');
/** The key of the thread's stopped flag on its global object. */
const STOPPED = Symbol.for('null3d.helperWorkersStopped');
/**
 * This thread's registry. A production sketch thread holds two copies of this module, the engine's
 * worker code and the sketch's own bundle, so every state that a stop sets belongs to the thread.
 */
const thread = globalThis as {
	[STOPS]?: Set<() => void>;
	[HOSTED]?: boolean;
	[STOPPED]?: boolean;
};
/** The thread's list. The first copy of this module in the thread makes it. */
const stops = thread[STOPS] ?? new Set<() => void>();
thread[STOPS] = stops;

/**
 * Says that this thread's page starts and ends the helper workers that the thread asks for, so a
 * helper asks the page for a port rather than starting a worker of its own. A page starts a worker
 * that a worker starts as that worker's child, and Chrome can leave the parent attached when a stop
 * ends both. The sketch worker says this as it starts.
 */
export function hostHelperWorkers(): void {
	thread[HOSTED] = true;
}

/** True when this thread's page starts and ends its helper workers. */
export function helpersAreHosted(): boolean {
	return thread[HOSTED] === true;
}

/** Forgets the page's hosting, as a test that only simulates a page needs. */
export function unhostHelperWorkers(): void {
	thread[HOSTED] = false;
}

/** Registers how to stop a helper worker; returns a function that forgets it again. */
export function onEngineStop(stop: () => void): () => void {
	if (thread[STOPPED] === true) {
		// A loader started after the stop, such as one whose code arrived while the engine stopped.
		// Stop it after this call, when the caller holds the function that forgets it, so that the
		// next engine on this thread starts a helper afresh rather than reusing one with no worker.
		let cancelled = false;
		queueMicrotask(() => {
			if (!cancelled) stop();
		});
		return () => {
			cancelled = true;
		};
	}
	stops.add(stop);
	return () => stops.delete(stop);
}

/** Stops every helper worker of this thread, and fails the loads that wait for one. */
export function stopHelperWorkers(): void {
	thread[STOPPED] = true;
	const each = [...stops];
	stops.clear();
	for (const stop of each) stop();
}

/** Says that the engine on this thread is starting, so its helpers start afresh. */
export function startHelperWorkers(): void {
	thread[STOPPED] = false;
}
