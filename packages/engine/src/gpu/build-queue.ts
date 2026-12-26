// The pipelines that wait for their turn to build in the background on the WebGPU path. A browser
// that compiles on one thread, as Safari does, answers for none of a large batch until most of it
// is done, and holds the work that the GPU was given meanwhile. So only some builds run at once,
// and the ones that a frame draws with go first. The queue also hears from the order of the ends
// whether the browser compiles on one thread, and then keeps fewer builds there (D-525).

import * as Slot from '../shared/slot';
import { RunningBuilds, STUCK_BUILD_MS } from './running-builds';

/** The builds that run at once where the browser reports fewer processors, or none. */
const FEWEST_AT_ONCE = 4;

/**
 * The builds that run at once in a browser that compiles them one after another: the one that
 * compiles, and the next, so the browser never waits for this thread.
 */
const IN_ORDER_AT_ONCE = 2;

/**
 * The ends in the order of the starts, each with a later build still running, that show a browser
 * that compiles one build after another. Where builds run side by side, a short one soon ends
 * before a longer one that started first.
 */
export const ENDS_IN_ORDER = 12;

/** The ms that a build must run for its end to count: stored programs come back in order anywhere. */
const REAL_BUILD_MS = 250;

/**
 * Who asks for a build, in the order of their turns: a frame, the list of the last start's first
 * frame, or a build that no frame needs yet, as another preset's.
 */
export const TURNS = ['frame', 'early', 'ahead'] as const;
export type Turn = (typeof TURNS)[number];

/** A build that has not started. */
interface Waiting {
	turn: Turn;
	readonly start: () => void;
	readonly reject: (error: Error) => void;
	readonly done: Promise<unknown>;
}

const stoppedError = () => new Error('the device went before the build started');

/** A build that failed says nothing about the order, as a refusal needs no compile. */
const noOrder = () => {};

/** Runs builds, at most `limit` at once, each in the order it came among those of its turn. */
export class BuildQueue {
	/** The builds that the browser runs now. One that waits here is none of them. */
	readonly runs = new RunningBuilds();
	/** The tokens of the running builds that hold a place, oldest first. */
	private readonly placed = new Set<number>();
	private waiting: Waiting[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private ended = false;
	/** The slots that keep what the ends showed, for the page and for the next device. */
	private slots: Int32Array | undefined;
	private endsInOrder = 0;
	/** The limit that comes back once a build ends before an older one, while few run. */
	private wide: number | undefined;

	constructor(private limit: number) {}

	/**
	 * Measures from the ends of the builds whether the browser compiles one after another, and
	 * keeps the answer in the control `slots`. An answer that is there already counts at once.
	 */
	watchOrder(slots: Int32Array): void {
		this.slots = slots;
		if (Atomics.load(slots, Slot.BuildOrder) === 1) this.wide = this.keepFew();
	}

	/** True when no build waits for its turn, and none that holds a place runs. */
	get idle(): boolean {
		return this.placed.size === 0 && this.waiting.length === 0;
	}

	/** True once the queue has stopped, as its device goes. */
	get stopped(): boolean {
		return this.ended;
	}

	/** True while a build waits for its turn. */
	get full(): boolean {
		return this.waiting.length > 0;
	}

	/**
	 * Starts `build` at once while there is room, else at its turn, and answers with its result. A
	 * queue that has stopped refuses it.
	 */
	run<T>(build: () => Promise<T>, turn: Turn = 'frame'): Promise<T> {
		if (this.ended) return Promise.reject(stoppedError());
		let resolve!: (built: T) => void;
		let reject!: (error: unknown) => void;
		const promise = new Promise<T>((resolved, rejected) => {
			resolve = resolved;
			reject = rejected;
		});
		const start = () => {
			const token = this.runs.start();
			const from = performance.now();
			this.placed.add(token);
			let built: Promise<T>;
			try {
				built = build();
			} catch (error) {
				built = Promise.reject(error);
			}
			const end = () => {
				this.runs.end(token);
				this.placed.delete(token);
				this.next();
			};
			built.then(() => this.noteOrder(token, performance.now() - from), noOrder);
			built.then(resolve, reject);
			built.then(end, end);
		};
		this.waiting.push({ turn, start, reject, done: promise });
		this.next();
		return promise;
	}

	/** Moves the build that answers `done` among those that a frame needs, if it still waits. */
	want(done: Promise<unknown>): void {
		const at = this.waiting.findIndex((waiting) => waiting.done === done);
		if (at < 0) return;
		const [wanted] = this.waiting.splice(at, 1) as [Waiting];
		wanted.turn = 'frame';
		this.waiting.push(wanted);
	}

	/** Refuses the builds of the last start's list that have not started. */
	dropEarly(): void {
		const dropped = this.waiting.filter(({ turn }) => turn === 'early');
		this.waiting = this.waiting.filter(({ turn }) => turn !== 'early');
		for (const { reject } of dropped) reject(new Error('no frame took the build'));
	}

	/**
	 * Refuses every build that has not started, and each that comes later, as the device goes. So
	 * nothing waits for a build that never starts. The ends that still come say nothing about the
	 * order, as a lost device ends every build at once.
	 */
	stop(): void {
		this.ended = true;
		this.slots = undefined;
		clearTimeout(this.timer);
		this.timer = undefined;
		for (const { reject } of this.waiting.splice(0)) reject(stoppedError());
	}

	/** Learns from the end of the build that `token` names, which ran for `ms`. */
	private noteOrder(token: number, ms: number): void {
		const { slots } = this;
		if (!slots) return;
		const known = Atomics.load(slots, Slot.BuildOrder);
		if (known === 2) return;
		if (this.runs.hasOlder(token)) {
			Atomics.store(slots, Slot.BuildOrder, 2);
			if (this.wide !== undefined) this.limit = this.wide;
		} else if (known === 0 && ms >= REAL_BUILD_MS && this.runs.size > 1) {
			if (++this.endsInOrder < ENDS_IN_ORDER) return;
			Atomics.store(slots, Slot.BuildOrder, 1);
			this.wide = this.keepFew();
		}
	}

	/** Runs few builds at once from now on, and returns the limit until now. */
	private keepFew(): number {
		const { limit } = this;
		this.limit = Math.min(limit, IN_ORDER_AT_ONCE);
		return limit;
	}

	private next(): void {
		while (this.placed.size < this.limit && this.waiting.length > 0) this.startFirst();
		if (this.waiting.length > 0) this.timer ??= setTimeout(this.giveWay, STUCK_BUILD_MS);
	}

	private startFirst(): void {
		for (const turn of TURNS) {
			const at = this.waiting.findIndex((waiting) => waiting.turn === turn);
			if (at < 0) continue;
			const [first] = this.waiting.splice(at, 1) as [Waiting];
			first.start();
			return;
		}
	}

	/**
	 * Gives the place of the oldest running build to a waiting one once none has ended for a stuck
	 * build's time, so builds that never end hold no other back for good.
	 */
	private readonly giveWay = (): void => {
		this.timer = undefined;
		if (this.waiting.length === 0) return;
		const left = STUCK_BUILD_MS - this.runs.idleMs();
		if (left > 0) {
			this.timer = setTimeout(this.giveWay, left);
			return;
		}
		const [oldest] = this.placed;
		if (oldest !== undefined) this.placed.delete(oldest);
		this.next();
	};
}

/**
 * The builds that may run at once: one for each processor that the browser reports, as a browser
 * that compiles in parallel gives each build a thread.
 */
export function buildsAtOnce(processors: number | undefined): number {
	return Math.max(processors ?? 0, FEWEST_AT_ONCE);
}
