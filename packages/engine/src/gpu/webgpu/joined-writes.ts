// Sends the pieces of a long buffer write, joined into writes of at least 4 MiB or one by one,
// whichever the browser takes faster. The core splits a write longer than one upload block into
// pieces, one per block, so no copy needs a long free stretch of its heap. Chrome takes a write of
// 4 MiB or more by a fast route, and a smaller one through its transfer memory at about a tenth of
// the speed: 120 MB in pieces of 256 KiB costs the page about 45 ms, and the same bytes copied into
// one buffer and written in writes of 4 MiB about 6 ms. Firefox and Safari take the pieces as fast as
// long writes, so the copy only adds time there. So the render worker times both routes on the
// device, never deciding from the browser's name, as the upload routes do (./upload-routes.ts). It
// sends each long run by the cheaper route, and now and then by the other, so both costs stay
// current. The joining buffer is given back once no joined run has come for a while, whether frames
// still replay or not.

import { STAGING_MAX_BYTES } from './upload-routes';

/** The fewest bytes that a joined write sends. */
export const JOINED_WRITE_BYTES = STAGING_MAX_BYTES;
/** The bytes of the buffer that joins the pieces, while it is held. */
export const JOINED_BUFFER_BYTES = 2 * JOINED_WRITE_BYTES;
/** Milliseconds with no joined run after which the joining buffer is given back. */
export const JOINED_IDLE_MS = 2000;
/** Long runs from one try of the costlier route to the next, once both routes have a cost. */
export const TRY_EVERY = 16;
/** The weight of a new sample in a route's cost. */
const WEIGHT = 0.25;

/** Runs a callback after a delay in milliseconds: the page's timer, or a test's. */
export type Schedule = (callback: () => void, ms: number) => unknown;

/** The pieces of one long write, sent joined or one by one. */
export class JoinedWrites {
	/** The joined bytes: as long as the longest joined write, which is under twice the shortest. */
	private scratch: Uint8Array | undefined;
	private target: GPUBuffer | undefined;
	/** The target's byte where the next write starts. */
	private at = 0;
	/** The bytes that the write being joined holds so far, and the bytes it will send. */
	private filled = 0;
	private length = 0;
	/** The bytes of the run that no write has taken yet, and of the whole run. */
	private left = 0;
	private runBytes = 0;
	/** Whether the current run goes up joined, and when it began, by `now`. */
	private joining = false;
	private started = 0;
	/** Each route's cost in milliseconds per byte, or NaN before its first run. */
	private joinedCost = Number.NaN;
	private pieceCost = Number.NaN;
	/** Long runs since the last try of the costlier route. */
	private runs = 0;
	/** When the last joined run began, by `now`. */
	private lastJoined = 0;
	/** Whether a check that gives the buffer back is scheduled. */
	private checking = false;

	constructor(
		private readonly schedule: Schedule = (callback, ms) => setTimeout(callback, ms),
		private readonly now: () => number = () => performance.now(),
	) {}

	/** The bytes that the joining buffer holds now: none, or {@link JOINED_BUFFER_BYTES}. */
	get heldBytes(): number {
		return this.scratch ? JOINED_BUFFER_BYTES : 0;
	}

	/** Whether the run that the last `begin` started goes up joined. */
	get joins(): boolean {
		return this.joining;
	}

	/** Starts a run of `bytes` bytes, at least {@link JOINED_WRITE_BYTES}, to `target` from `offset`. */
	begin(target: GPUBuffer, offset: number, bytes: number): void {
		this.target = target;
		this.at = offset;
		this.filled = 0;
		this.left = bytes;
		this.runBytes = bytes;
		this.joining = this.choose();
		this.started = this.now();
		if (!this.joining) return;
		this.lastJoined = this.started;
		if (!this.checking) {
			this.checking = true;
			this.schedule(this.release, JOINED_IDLE_MS);
		}
	}

	/**
	 * True when the next run goes up joined: a route with no cost yet is tried first, the joined one
	 * before the pieces, then the cheaper route, and the other one run in {@link TRY_EVERY}.
	 */
	private choose(): boolean {
		if (Number.isNaN(this.joinedCost)) return true;
		if (Number.isNaN(this.pieceCost)) return false;
		const joinedCheaper = this.joinedCost <= this.pieceCost;
		this.runs = (this.runs + 1) % TRY_EVERY;
		return this.runs === 0 ? !joinedCheaper : joinedCheaper;
	}

	/**
	 * Gives the joining buffer back once {@link JOINED_IDLE_MS} have passed with no joined run, so a
	 * page that loaded its content once keeps none, or checks again when that time comes.
	 */
	private readonly release = (): void => {
		const idle = this.now() - this.lastJoined;
		if (idle < JOINED_IDLE_MS) {
			this.schedule(this.release, JOINED_IDLE_MS - idle);
			return;
		}
		this.checking = false;
		this.scratch = undefined;
	};

	/**
	 * Sends the run's next `size` bytes, from `source` in `memory`. A joined run sends each joined
	 * write as it fills. When the run ends, its time becomes a sample of its route's cost.
	 */
	add(queue: GPUQueue, memory: ArrayBufferLike, source: number, size: number): void {
		const target = this.target;
		if (!target || size > this.left) throw new Error('a joined piece runs past its run');
		if (this.joining) this.join(queue, target, memory, source, size);
		else {
			queue.writeBuffer(target, this.at, memory, source, size);
			this.at += size;
			this.left -= size;
		}
		if (this.left > 0) return;
		this.target = undefined;
		const cost = (this.now() - this.started) / this.runBytes;
		if (this.joining)
			this.joinedCost = Number.isNaN(this.joinedCost)
				? cost
				: this.joinedCost + WEIGHT * (cost - this.joinedCost);
		else
			this.pieceCost = Number.isNaN(this.pieceCost)
				? cost
				: this.pieceCost + WEIGHT * (cost - this.pieceCost);
	}

	/**
	 * Copies a piece into the joining buffer, and sends each joined write as it fills. A write takes
	 * the next {@link JOINED_WRITE_BYTES} of the run, or the whole rest of the run when less than
	 * twice that is left, so that no write is shorter. Each piece is read through a view made for that
	 * copy alone, so no view keeps the memory's buffer after a growth (hard rule 20).
	 */
	private join(
		queue: GPUQueue,
		target: GPUBuffer,
		memory: ArrayBufferLike,
		source: number,
		size: number,
	): void {
		this.scratch ??= new Uint8Array(JOINED_BUFFER_BYTES);
		let from = source;
		let rest = size;
		while (rest > 0) {
			if (this.filled === 0)
				this.length = this.left >= 2 * JOINED_WRITE_BYTES ? JOINED_WRITE_BYTES : this.left;
			const take = Math.min(rest, this.length - this.filled);
			this.scratch.set(new Uint8Array(memory, from, take), this.filled);
			this.filled += take;
			this.left -= take;
			from += take;
			rest -= take;
			if (this.filled === this.length) {
				queue.writeBuffer(target, this.at, this.scratch, 0, this.length);
				this.at += this.length;
				this.filled = 0;
			}
		}
	}
}
