/**
 * How long, in ms, a pipeline build may compile before it counts as stuck. A measurement waits
 * while a build compiles for less than this, and leaves out one that compiles longer, such as one
 * that a driver never ends. It is longer than the longest frame that one pipeline's build held on
 * an iPhone 17, 2.09 s.
 */
export const STUCK_BUILD_MS = 2500;

/** When each pipeline build that the browser runs now started. */
export class RunningBuilds {
	private next = 0;
	private readonly since = new Map<number, number>();

	/** Notes a build that starts now, and returns the token that ends it. */
	start(): number {
		const token = ++this.next;
		this.since.set(token, performance.now());
		return token;
	}

	/** Notes the end or failure of the build that `token` names. */
	end(token: number): void {
		this.since.delete(token);
	}

	/** The builds that run now. */
	get size(): number {
		return this.since.size;
	}

	/** The builds that run now and started less than `STUCK_BUILD_MS` before `now`. */
	young(now = performance.now()): number {
		let young = 0;
		for (const since of this.since.values()) if (now - since < STUCK_BUILD_MS) young++;
		return young;
	}
}
