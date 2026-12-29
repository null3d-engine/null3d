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
//
// A scene that uploads this much in every frame joins in every frame, so a joined run makes no
// object. A view of each piece would be one. So the copy reads the memory through views of whole
// cells of it, which it keeps, and which overlap the pieces' ends. The fractions live in a typed
// array, because a fraction in a field is a new number object at each store, and few runs read the
// clock, because each reading can be one too.

import type { MemoryViews, ViewHolder } from '../../shared/memory-views';
import { STAGING_MAX_BYTES } from './upload-routes';

/** The fewest bytes that a joined write sends. */
export const JOINED_WRITE_BYTES = STAGING_MAX_BYTES;
/**
 * The bytes of a cell, the part of the engine's memory that one kept view covers. A WebAssembly
 * memory grows in pages of this size, so its last cell is whole. Smaller cells take more views, and
 * larger ones copy more bytes that no piece holds.
 */
export const CELL_BYTES = 64 * 1024;
/** Where the joined bytes start in the joining buffer, behind room for the first cell's start. */
const JOINED_AT = CELL_BYTES;
/** Where the joining buffer sets joined bytes aside, behind the longest write and its last cell. */
const ASIDE_AT = JOINED_AT + 2 * JOINED_WRITE_BYTES + CELL_BYTES;
/** The bytes of the buffer that joins the pieces, while it is held. */
export const JOINED_BUFFER_BYTES = ASIDE_AT + CELL_BYTES;
/**
 * Milliseconds with no joined run after which the joining buffer is given back. A joined run counts
 * for the check that comes next, so the buffer can stay for up to twice as long.
 */
export const JOINED_IDLE_MS = 2000;
/**
 * Long runs from one try of the costlier route to the next, once both routes have a cost. The try
 * and the run after it, by the cheaper route, are the ones that the clock times.
 */
export const TRY_EVERY = 16;
/** The weight of a new sample in a route's cost, where it leaves the same route cheaper. */
const WEIGHT = 0.25;

/** The places of the fractions: when the current run began, and each route's cost per byte. */
const STARTED = 0;
const JOINED_COST = 1;
const PIECE_COST = 2;

/** Runs a callback after a delay in milliseconds: the page's timer, or a test's. */
export type Schedule = (callback: () => void, ms: number) => unknown;
/** Stops what a {@link Schedule} returned, before its callback runs. */
export type Unschedule = (timer: unknown) => void;

/** The pieces of one long write, sent joined or one by one. */
export class JoinedWrites implements ViewHolder {
	/** The joining buffer. A joined write is under twice the shortest one, so each fits in it. */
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
	/** Whether the current run goes up joined, and whether the clock times it. */
	private joining = false;
	private timed = true;
	/** When the run began, by `now`, and each route's milliseconds per byte. */
	private readonly times = new Float64Array(3);
	/** The routes that have a cost: none, the joined one, or both. */
	private known = 0;
	/** Long runs since the last try of the costlier route. */
	private runs = 0;
	/** Whether the last timed run made the other route the cheaper one, which a second run confirms. */
	private doubted = false;
	/** Whether a check that gives the buffer back is scheduled, and a joined run came since then. */
	private checking = false;
	private used = false;
	private timer: unknown;
	/** The memory that the kept views read, and the view of each cell of it that a copy has read. */
	private memory: ArrayBufferLike | undefined;
	private cells = new Map<number, Uint8Array>();

	constructor(
		private readonly schedule: Schedule = (callback, ms) => setTimeout(callback, ms),
		private readonly now: () => number = () => performance.now(),
		private readonly unschedule: Unschedule = (timer) => clearTimeout(timer as number),
	) {}

	/** The bytes that the joining buffer holds now: none, or {@link JOINED_BUFFER_BYTES}. */
	get heldBytes(): number {
		return this.scratch ? JOINED_BUFFER_BYTES : 0;
	}

	/** Whether the run that the last `begin` started goes up joined. */
	get joins(): boolean {
		return this.joining;
	}

	/** Has `views` tell this object when the memory grows, so that it drops its views of it. */
	watchMemory(views: MemoryViews): void {
		views.holdViews(this);
	}

	/** Forgets the views of the memory's cells, which the next joined run makes again. */
	dropViews(): void {
		this.memory = undefined;
		if (this.cells.size > 0) this.cells = new Map();
	}

	/** Gives the joining buffer and the views back at once, so that nothing holds the memory. */
	destroy(): void {
		if (this.checking) this.unschedule(this.timer);
		this.checking = false;
		this.timer = undefined;
		this.target = undefined;
		this.scratch = undefined;
		this.dropViews();
	}

	/** Starts a run of `bytes` bytes, at least {@link JOINED_WRITE_BYTES}, to `target` from `offset`. */
	begin(target: GPUBuffer, offset: number, bytes: number): void {
		this.target = target;
		this.at = offset;
		this.filled = 0;
		this.left = bytes;
		this.runBytes = bytes;
		this.joining = this.choose();
		if (this.timed) this.times[STARTED] = this.now();
		if (!this.joining) return;
		this.used = this.checking;
		if (!this.checking) {
			this.checking = true;
			this.timer = this.schedule(this.release, JOINED_IDLE_MS);
		}
	}

	/**
	 * True when the next run goes up joined: a route with no cost yet is tried first, the joined one
	 * before the pieces, then the cheaper route, and the other one run in {@link TRY_EVERY}. A run whose time would change
	 * the cheaper route is made again first, so one stall of the page changes nothing, and a change of
	 * the device's speed shows two runs after the clock first sees it.
	 */
	private choose(): boolean {
		this.timed = true;
		if (this.known < 2) return this.known === 0;
		if (this.doubted) return this.joining;
		// Array elements are compared in place, as a fraction passed to a call can become an object.
		const { times } = this;
		const joinedCheaper = (times[JOINED_COST] as number) <= (times[PIECE_COST] as number);
		this.runs = (this.runs + 1) % TRY_EVERY;
		this.timed = this.runs <= 1;
		return this.runs === 0 ? !joinedCheaper : joinedCheaper;
	}

	/**
	 * Gives the joining buffer back once {@link JOINED_IDLE_MS} have passed with no joined run, so a
	 * page that loaded its content once keeps none, or checks again after the same time.
	 */
	private readonly release = (): void => {
		if (this.used) {
			this.used = false;
			this.timer = this.schedule(this.release, JOINED_IDLE_MS);
			return;
		}
		this.checking = false;
		this.timer = undefined;
		this.scratch = undefined;
		this.dropViews();
	};

	/**
	 * Sends the run's next `size` bytes, from `source` in `memory`. A joined run sends each joined
	 * write as it fills. When a timed run ends, its time becomes a sample of its route's cost.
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
		if (!this.timed) return;
		const { times } = this;
		const route = this.joining ? JOINED_COST : PIECE_COST;
		const cost = (this.now() - (times[STARTED] as number)) / this.runBytes;
		if (this.known < 2) {
			this.known++;
			times[route] = cost;
			return;
		}
		const other = this.joining ? PIECE_COST : JOINED_COST;
		const cheaper = (times[route] as number) <= (times[other] as number);
		if (cheaper === cost <= (times[other] as number)) {
			this.doubted = false;
			times[route] = (times[route] as number) * (1 - WEIGHT) + WEIGHT * cost;
			return;
		}
		times[route] = cost;
		this.doubted = !this.doubted;
	}

	/**
	 * Copies a piece into the joining buffer, and sends each joined write as it fills. A write takes
	 * the next {@link JOINED_WRITE_BYTES} of the run, or the whole rest of the run when less than
	 * twice that is left, so that no write is shorter.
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
			this.copy(this.scratch, memory, from, take);
			this.filled += take;
			this.left -= take;
			from += take;
			rest -= take;
			if (this.filled === this.length) {
				queue.writeBuffer(target, this.at, this.scratch, JOINED_AT, this.length);
				this.at += this.length;
				this.filled = 0;
			}
		}
	}

	/**
	 * Copies `size` bytes of `memory` from `source` behind the joined bytes, as whole cells. The
	 * first cell can start before the source, and so cover joined bytes, which are set aside and put
	 * back. The last cell can end after it, and the next piece or write covers those bytes.
	 */
	private copy(scratch: Uint8Array, memory: ArrayBufferLike, source: number, size: number): void {
		if (memory !== this.memory) {
			this.dropViews();
			this.memory = memory;
		}
		const end = source + size;
		if (end > memory.byteLength) throw new RangeError('a joined piece runs past the memory');
		const early = source % CELL_BYTES;
		let cell = (source - early) / CELL_BYTES;
		let to = JOINED_AT + this.filled - early;
		if (early > 0) scratch.copyWithin(ASIDE_AT, to, to + early);
		scratch.set(this.cell(memory, cell), to);
		if (early > 0) scratch.copyWithin(to, ASIDE_AT, ASIDE_AT + early);
		for (cell++; cell * CELL_BYTES < end; cell++) {
			to += CELL_BYTES;
			scratch.set(this.cell(memory, cell), to);
		}
	}

	/** The kept view of a cell of `memory`, made at its first use. */
	private cell(memory: ArrayBufferLike, index: number): Uint8Array {
		let view = this.cells.get(index);
		if (view === undefined) {
			const start = index * CELL_BYTES;
			view = new Uint8Array(memory, start, Math.min(CELL_BYTES, memory.byteLength - start));
			this.cells.set(index, view);
		}
		return view;
	}
}
