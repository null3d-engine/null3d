// Joins the pieces of a long buffer write into writes of at least 4 MiB. The core splits a write
// longer than one upload block into pieces, one per block, so no copy needs a long free stretch of
// its heap. Chrome takes a write of 4 MiB or more by a fast route, and a smaller one through its
// transfer memory at about a tenth of the speed: 120 MB in pieces of 256 KiB costs the page about
// 36 ms, and the same bytes copied into one buffer and written at once about 5 ms. So the pieces of
// a long run are copied, in order, into a buffer of the page's own that the next run reuses, and
// that is given back once no long run has come for a while.

import { STAGING_MAX_BYTES } from './upload-routes';

/** The fewest bytes that a joined write sends. */
export const JOINED_WRITE_BYTES = STAGING_MAX_BYTES;
/** The bytes of the buffer that joins the pieces, while it is held. */
export const JOINED_BUFFER_BYTES = 2 * JOINED_WRITE_BYTES;
/** Submits with no long run after which the joining buffer is given back. */
export const JOINED_IDLE_SUBMITS = 120;

/** The pieces of one long write, joined into writes of at least {@link JOINED_WRITE_BYTES}. */
export class JoinedWrites {
	/** The joined bytes: as long as the longest joined write, which is under twice the shortest. */
	private scratch: Uint8Array | undefined;
	/** A view of the memory that the pieces come from, made again when the memory changes. */
	private view: Uint8Array | undefined;
	private target: GPUBuffer | undefined;
	/** The target's byte where the write being joined starts. */
	private at = 0;
	/** The bytes that the write being joined holds so far, and the bytes it will send. */
	private filled = 0;
	private length = 0;
	/** The bytes of the run that no write has taken yet. */
	private left = 0;
	/** Submits since the last long run. */
	private idle = 0;

	/** The bytes that the joining buffer holds now: none, or {@link JOINED_BUFFER_BYTES}. */
	get heldBytes(): number {
		return this.scratch ? JOINED_BUFFER_BYTES : 0;
	}

	/** Starts a run of `bytes` bytes, at least {@link JOINED_WRITE_BYTES}, to `target` from `offset`. */
	begin(target: GPUBuffer, offset: number, bytes: number): void {
		this.target = target;
		this.at = offset;
		this.filled = 0;
		this.left = bytes;
		this.idle = 0;
	}

	/**
	 * Counts a submit. After {@link JOINED_IDLE_SUBMITS} submits with no long run, the joining buffer
	 * and the view of the memory are given back, so a page that loaded its content once keeps neither.
	 */
	submitted(): void {
		if (!this.scratch || ++this.idle < JOINED_IDLE_SUBMITS) return;
		this.scratch = undefined;
		this.view = undefined;
	}

	/**
	 * Adds the run's next `size` bytes, from `source` in `memory`, and sends each joined write as it
	 * fills. A write takes the next {@link JOINED_WRITE_BYTES} of the run, or the whole rest of the
	 * run when less than twice that is left, so that no write is shorter.
	 */
	add(queue: GPUQueue, memory: ArrayBufferLike, source: number, size: number): void {
		const target = this.target;
		if (!target || size > this.left) throw new Error('a joined piece runs past its run');
		if (this.view?.buffer !== memory) this.view = new Uint8Array(memory);
		this.scratch ??= new Uint8Array(JOINED_BUFFER_BYTES);
		let from = source;
		let rest = size;
		while (rest > 0) {
			if (this.filled === 0)
				this.length = this.left >= 2 * JOINED_WRITE_BYTES ? JOINED_WRITE_BYTES : this.left;
			const take = Math.min(rest, this.length - this.filled);
			this.scratch.set(this.view.subarray(from, from + take), this.filled);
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
		if (this.left === 0) this.target = undefined;
	}
}
