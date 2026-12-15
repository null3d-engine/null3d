// How the engine's threads wait for each other without blocking. A thread waits for a control slot
// to change. Where the browser has Atomics.waitAsync, the wait watches the slot, and Atomics.notify
// ends it. Firefox before 145 lacks it, and ?wake=message acts it out. There the thread that changes
// a slot also sends a message to the thread that runs the sketch, the one thread that waits this
// way, and any such message ends each of that thread's waits. So a wait can end before its slot
// changes, and every caller checks its slot again after a wait.

import { setTimeout } from '../host/services/timers';

/** The message that wakes the thread that runs the sketch. */
export const WAKE = { type: 'wake' } as const;

/** What carries wake messages to the thread that runs the sketch: its worker, or a port to it. */
export interface WakeTarget {
	postMessage(message: typeof WAKE): void;
}

interface WakeState {
	/** True when this thread's waits end at wake messages, not at Atomics.notify. */
	byMessage: boolean;
	/** This thread's waits for a wake message. */
	waiters: (() => void)[];
	/** The result object of this thread's latest `Atomics.waitAsync`, which `waitAsync` keeps. */
	lastWait: unknown;
}

/** The key of the thread's wake state on its global object. */
const STATE = Symbol.for('null3d.wakes');
/** The thread's global object, which holds the wake state for every copy of this module. */
const thread = globalThis as { [STATE]?: WakeState };
/** The thread's wake state. The first copy of this module in the thread makes it. */
const state: WakeState = thread[STATE] ?? { byMessage: false, waiters: [], lastWait: undefined };
thread[STATE] = state;

/** Sets whether this thread's waits end at wake messages rather than at Atomics.notify. */
export function setWakeByMessage(byMessage: boolean): void {
	state.byMessage = byMessage;
}

/**
 * Starts `Atomics.waitAsync` on `view[index]` while it holds `value`, for at most `timeout` ms, and
 * returns the wait's promise, or undefined when the wait ended at once. The browser's result object
 * stays alive until the thread's next wait. V8 reaches that object's hidden class from Object's by
 * transitions, which it holds weakly, so a full garbage collection with no such object alive frees
 * the class. V8 then discards every optimized function that checked it, the frame loop among them,
 * and compiles them again over the next seconds. One live result keeps the class.
 */
export function waitAsync(
	view: Int32Array,
	index: number,
	value: number,
	timeout?: number,
): Promise<unknown> | undefined {
	const wait = Atomics.waitAsync(view, index, value, timeout);
	state.lastWait = wait;
	return wait.async ? wait.value : undefined;
}

/**
 * A promise that settles when the slot no longer holds `value`, or undefined when it holds another
 * value already. With wake messages, it settles at the next one, which may come before the slot
 * changes. A plain function, so a wait with Atomics.waitAsync makes no promise beyond the browser's
 * own.
 */
export function slotChange(
	slots: Int32Array,
	slot: number,
	value: number,
): Promise<unknown> | undefined {
	if (!state.byMessage) return waitAsync(slots, slot, value);
	if (Atomics.load(slots, slot) !== value) return undefined;
	return new Promise<void>((resolve) => {
		state.waiters.push(resolve);
	});
}

/**
 * How long a wait outside the frame loop lasts before its caller checks the slot again, in ms.
 * Safari can leave a worker's Atomics.waitAsync waiting after the notify that should end it, until
 * the worker's event loop turns for another reason. The timer turns it.
 */
export const RECHECK_MS = 50;

/**
 * A promise that settles as `slotChange`'s does, or after `RECHECK_MS` at the latest, or undefined
 * when the slot holds another value already. It makes a timer for each wait, so it suits the waits
 * of a start, not those of the frame loop. On memory that no other thread shares, it waits for the
 * timer alone.
 */
export function slotChangeOrRecheck(
	slots: Int32Array,
	slot: number,
	value: number,
): Promise<unknown> | undefined {
	const recheck = () => new Promise((resolve) => setTimeout(() => resolve(undefined), RECHECK_MS));
	// No browser watches memory that no other thread shares, as in the single-threaded build. Only
	// this thread can change such a slot, on a later turn of its event loop, which a recheck sees.
	const shared =
		typeof SharedArrayBuffer === 'function' && slots.buffer instanceof SharedArrayBuffer;
	if (!shared) return Atomics.load(slots, slot) === value ? recheck() : undefined;
	const change = slotChange(slots, slot, value);
	return change && Promise.race([change, recheck()]);
}

/** Ends each of this thread's waits for a wake message. */
export function wakeWaiters(): void {
	const { waiters } = state;
	for (let resolve = waiters.pop(); resolve; resolve = waiters.pop()) resolve();
}

/**
 * Wakes the threads that wait for a slot, after this thread changed it. With wake messages, it also
 * ends this thread's own waits, and sends a wake message through `to`, where another thread runs the
 * sketch.
 */
export function notifySlot(slots: Int32Array, slot: number, to?: WakeTarget): void {
	Atomics.notify(slots, slot);
	if (!state.byMessage) return;
	wakeWaiters();
	to?.postMessage(WAKE);
}
