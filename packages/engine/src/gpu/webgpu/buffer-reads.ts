// The reads of GPU buffers that draw lists ask for (`ReadBuffer`) on the WebGPU path. Each read maps
// its buffer once the frame's commands are submitted, copies the bytes into engine memory through
// the read sink, and unmaps the buffer before its control slot rises, so the code that waits for
// the slot may use the buffer again at once. Reads come from a pool, each with its callbacks made
// once, so a read in every frame allocates nothing but the view of the mapped bytes. A map or its
// bytes can fail while the device lives on, as in Safari while its GPU process compiles for a long
// time. The buffer keeps its bytes, so the read asks for them again a little
// later, by a timer, as a still view replays no frame.

import { messageOf } from '../../errors/message';
import { DEV } from '../../shared/dev';
import type { ReadSink } from '../readback';
import { LONG_CALL_MS, mappedRange, READ_TRIES, RETRY_MS } from './mapped';

/** One read: its buffer's range, and where its bytes go. */
class BufferRead {
	buffer: GPUBuffer | undefined;
	offset = 0;
	size = 0;
	destination = 0;
	slot = 0;
	sink: ReadSink | undefined;
	/** The times that this read has failed. */
	failures = 0;
	/** True once its buffer is destroyed, which leaves it nothing to read. */
	dropped = false;

	constructor(private readonly reads: BufferReads) {}

	/** Copies the mapped bytes into engine memory, then frees the buffer and raises the slot. */
	readonly mapped = (): void => {
		const { buffer, sink, slot } = this;
		if (!buffer) return;
		const asked = performance.now();
		try {
			sink?.bytes.set(
				new Uint8Array(mappedRange(buffer, this.size, this.offset)),
				this.destination,
			);
		} catch (error) {
			buffer.unmap();
			if (performance.now() - asked > LONG_CALL_MS) this.failures = READ_TRIES;
			this.failed(error);
			return;
		}
		buffer.unmap();
		this.reads.release(this);
		sink?.done(slot);
	};

	/**
	 * A map fails when the buffer is destroyed during it, which drops the read on purpose, and
	 * when the device is lost, which the loss path reports. A map that WebGPU rejects also reports
	 * a validation error, which the renderer's watch of uncaught GPU errors reports in every build.
	 * Any other failure leaves the read to try again, until it has failed `READ_TRIES` times
	 * or a call held the thread for long.
	 */
	readonly failed = (error: unknown): void => {
		const dropped = this.dropped || (error as { name?: string } | null)?.name === 'AbortError';
		if (!dropped && ++this.failures < READ_TRIES) {
			setTimeout(this.again, RETRY_MS);
			return;
		}
		if (!dropped) this.sink?.failed(this.slot);
		this.reads.release(this);
		if (DEV && !dropped) console.warn(`null3D: a read of a GPU buffer failed: ${messageOf(error)}`);
	};

	/** Starts the map of the read's buffer. */
	map(): void {
		(this.buffer as GPUBuffer)
			.mapAsync(GPUMapMode.READ, this.offset, this.size)
			.then(this.mapped, this.failed);
	}

	/** Maps the buffer of a read that failed again, unless it was destroyed since. */
	private readonly again = (): void => {
		if (this.dropped) this.reads.release(this);
		else this.map();
	};
}

/** The reads of a WebGPU backend: those of the frame being replayed, and the pool. */
export class BufferReads {
	/** The reads of the list being replayed, which map once its commands are submitted. */
	private readonly queued: BufferRead[] = [];
	/** The reads whose buffers map now, or wait to map again. */
	private readonly mapping: BufferRead[] = [];
	private readonly free: BufferRead[] = [];

	/** Queues a read of `size` bytes of `buffer` from `offset`, for `start` to map. */
	add(buffer: GPUBuffer, offset: number, size: number, destination: number, slot: number): void {
		const read = this.free.pop() ?? new BufferRead(this);
		read.buffer = buffer;
		read.offset = offset;
		read.size = size;
		read.destination = destination;
		read.slot = slot;
		read.failures = 0;
		read.dropped = false;
		this.queued.push(read);
	}

	/**
	 * Starts the map of each queued read, now that the commands before it are submitted. Without a
	 * sink, as when a test replays a list outside a running engine, the buffer still maps, and its
	 * bytes go nowhere.
	 */
	start(sink: ReadSink | undefined): void {
		const { queued } = this;
		if (queued.length === 0) return;
		for (const read of queued) {
			read.sink = sink;
			this.mapping.push(read);
			read.map();
		}
		queued.length = 0;
	}

	/**
	 * Drops the queued reads of a buffer that is destroyed, whose map would fail, so their slots
	 * never rise. A map under way fails by itself when the buffer is destroyed, and is not tried again.
	 */
	drop(buffer: GPUBuffer): void {
		const { queued } = this;
		let kept = 0;
		for (const read of queued) {
			if (read.buffer === buffer) this.release(read);
			else queued[kept++] = read;
		}
		queued.length = kept;
		for (const read of this.mapping) if (read.buffer === buffer) read.dropped = true;
	}

	/** Returns a finished read to the pool. */
	release(read: BufferRead): void {
		const at = this.mapping.indexOf(read);
		if (at >= 0) {
			this.mapping[at] = this.mapping[this.mapping.length - 1] as BufferRead;
			this.mapping.pop();
		}
		read.buffer = undefined;
		read.sink = undefined;
		this.free.push(read);
	}
}
