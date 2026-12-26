// The pipelines that wait for their turn to build in the background on the WebGPU path. A browser
// that compiles on one thread, as Safari does, answers for none of a large batch until most of it
// is done, and holds the work that the GPU was given meanwhile. So only some builds run at once,
// and the ones that a frame draws with go first (D-525).

import { RunningBuilds, STUCK_BUILD_MS } from './running-builds';

/** The builds that run at once where the browser reports fewer processors, or none. */
const FEWEST_AT_ONCE = 4;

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

/** Runs builds, at most `limit` at once, each in the order it came among those of its turn. */
export class BuildQueue {
	/** The builds that the browser runs now. One that waits here is none of them. */
	readonly runs = new RunningBuilds();
	/** The tokens of the running builds that hold a place, oldest first. */
	private readonly placed = new Set<number>();
	private waiting: Waiting[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private ended = false;

	constructor(private readonly limit: number) {}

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
	 * nothing waits for a build that never starts.
	 */
	stop(): void {
		this.ended = true;
		clearTimeout(this.timer);
		this.timer = undefined;
		for (const { reject } of this.waiting.splice(0)) reject(stoppedError());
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
