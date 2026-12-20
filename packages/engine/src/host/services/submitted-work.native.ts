// The report of finished GPU work, native side: the host's queue calls one callback for each
// request, so a request allocates no promise.

interface NativeQueueWorkDone {
	observeWorkDone(callback: () => void): void;
	requestWorkDone(): void;
}

/** Requests that the ring holds before it first grows. */
const FIRST_CAPACITY = 8;

/**
 * One work-done observation for a queue, shared by everything that asks it. Each request and
 * callback keeps submit order, so a callback answers the request that it belongs to.
 */
class NativeWorkDone {
	private pending: Array<(() => void) | undefined> = [];
	private head = 0;
	private count = 0;

	constructor(private readonly queue: NativeQueueWorkDone) {
		queue.observeWorkDone(this.onDone);
	}

	request(done: () => void): void {
		if (this.count === this.pending.length) this.grow();
		this.pending[(this.head + this.count) % this.pending.length] = done;
		this.count++;
		this.queue.requestWorkDone();
	}

	private readonly onDone = () => {
		if (this.count === 0) return;
		const slot = this.head;
		const done = this.pending[slot];
		this.pending[slot] = undefined;
		this.head = (slot + 1) % this.pending.length;
		this.count--;
		if (done) done();
	};

	private grow(): void {
		const capacity = this.pending.length === 0 ? FIRST_CAPACITY : this.pending.length * 2;
		const next: Array<(() => void) | undefined> = new Array(capacity);
		for (let i = 0; i < this.count; i++) {
			next[i] = this.pending[(this.head + i) % this.pending.length];
		}
		this.pending = next;
		this.head = 0;
	}
}

const observations = new WeakMap<GPUQueue, NativeWorkDone>();

/**
 * Returns the call that asks for one `onDone`, once the GPU has finished everything submitted to
 * `queue` up to that call. The answers come in the order of the requests.
 */
export function workDoneRequester(queue: GPUQueue, onDone: () => void): () => void {
	let shared = observations.get(queue);
	if (shared === undefined) {
		shared = new NativeWorkDone(queue as unknown as NativeQueueWorkDone);
		observations.set(queue, shared);
	}
	const observation = shared;
	return () => observation.request(onDone);
}
