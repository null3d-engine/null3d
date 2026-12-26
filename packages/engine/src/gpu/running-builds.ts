/**
 * How long, in ms, the builds may run with none ending before they count as stuck. A measurement
 * waits while builds run, and leaves them out once none has ended for this long, such as when a
 * driver never ends one. Each build that ends starts the wait again, so a chain or a queue of
 * normal builds keeps it, however long the browser takes to start each. It is longer than the
 * longest frame that one pipeline's build held on an iPhone 17, 2.09 s.
 */
export const STUCK_BUILD_MS = 2500;

/**
 * How long, in ms, the builds may run with none ending before the engine takes them as never to
 * end. It is longer than the longest such time of a browser that went on in the end: Safari on an
 * iPhone 18 Pro took 35 s to end the first of 64 builds.
 */
export const ENDLESS_BUILD_MS = 60_000;

/** The pipeline builds that the browser runs now, and when they last made progress. */
export class RunningBuilds {
	private next = 0;
	private readonly running = new Set<number>();
	/** When the last build ended, or when builds began to run after none ran. */
	private progressAt = 0;

	/** Notes a build that starts now, and returns the token that ends it. */
	start(): number {
		if (this.running.size === 0) this.progressAt = performance.now();
		const token = ++this.next;
		this.running.add(token);
		return token;
	}

	/** Notes the end or failure of the build that `token` names. */
	end(token: number): void {
		if (this.running.delete(token)) this.progressAt = performance.now();
	}

	/** True while a build runs that started before the one that `token` names. */
	hasOlder(token: number): boolean {
		for (const running of this.running) return running < token;
		return false;
	}

	/** The builds that run now. */
	get size(): number {
		return this.running.size;
	}

	/** True while builds run that may still end, however slowly. */
	mayEnd(now = performance.now()): boolean {
		return this.running.size > 0 && this.idleMs(now) < ENDLESS_BUILD_MS;
	}

	/** The ms since the last build ended, or since builds began to run after none ran. */
	idleMs(now = performance.now()): number {
		return now - this.progressAt;
	}

	/** The builds that run now, or none once none has ended for `STUCK_BUILD_MS` before `now`. */
	compiling(now = performance.now()): number {
		return this.idleMs(now) < STUCK_BUILD_MS ? this.running.size : 0;
	}
}
