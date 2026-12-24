// The pixel unpack buffers that later writes into data textures go through. The GPU copies the
// texels out of such a buffer in order with its other work, so a write into a texture that the GPU
// still reads waits for nothing.
//
// The buffer has the same trouble as the texture: a write into it after a copy out of it makes a
// browser wait until the GPU has finished the copy, or move the whole buffer. So the bytes of many
// writes go into the buffer first, and each copy then comes in its own place in the draw list. A
// draw between two writes of one texture therefore still reads the first one, as each write has its
// own bytes in the buffer.
//
// One such round holds at most `ROUND_BYTES`. A frame that writes more takes more rounds, and each
// one after the first gives the buffer new storage, which waits for no copy of the round before.
//
// A round knows only the textures that hold texels when it starts. A texture that the list makes
// takes every write of that round straight from engine memory. The texels are right, and a browser
// may wait once for a draw that reads the texture between two of those writes. A write larger than
// a round goes the same way.

import * as G from '../../generated/gpu';
import type { GpuMemory } from '../memory';

/**
 * The buffers of the ring: one for the frame being replayed and one for each frame that the GPU may
 * still be reading.
 */
const RING = 3;
/** Each write's place in a buffer is aligned to this, the largest texel's size. */
const ALIGNMENT = 16;
/** The most bytes of a round, and so the largest that a buffer grows. */
export const ROUND_BYTES = 8 << 20;
/** The frames after which a buffer that no round among them filled to half gets half as large. */
export const SHRINK_FRAMES = 300;
/** The words of a texture write that a round reads, counted from the write's header. */
const TEXTURE = 1;
const SOURCE = 9;
const BYTES = 10;

/** What the rounds ask of the backend. */
interface RewriteHost {
	/** True for a texture that takes its writes through a buffer, by its id. */
	rewrites(texture: number): boolean;
	/** Writes bytes of engine memory from `source` into the bound unpack buffer. */
	write(offset: number, source: number, bytes: number): void;
}

/** One buffer of the ring. */
interface RingBuffer {
	buffer: WebGLBuffer | null;
	size: number;
	/** The frames that took this buffer since a round last filled more than half of it. */
	idle: number;
}

/** The rounds of texture rewrites of each replayed frame. */
export class TextureRewrites {
	private readonly ring = Array.from(
		{ length: RING },
		(): RingBuffer => ({ buffer: null, size: 0, idle: 0 }),
	);
	/** The ring's buffer of the replay under way, and whether a round has gone into it. */
	private current = this.ring[0] as RingBuffer;
	private frame = 0;
	private used = false;
	/** The word of each write of the round, in the order of the list, and its place in the buffer. */
	private readonly words: number[] = [];
	private readonly places: number[] = [];
	private count = 0;
	/** The first write of the round that the replay has not reached. */
	private next = 0;

	constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly gpuMemory: GpuMemory,
		private readonly host: RewriteHost,
	) {}

	/** Starts a replayed frame, in the next buffer of the ring. */
	begin(): void {
		const current = this.ring[this.frame++ % RING] as RingBuffer;
		this.current = current;
		this.used = false;
		this.count = 0;
		this.next = 0;
		// A scene that loads writes far more than it does later, so its room goes back.
		if (current.size > 0 && ++current.idle > SHRINK_FRAMES / RING) {
			this.bind();
			this.resize(current.size >> 1);
			this.gl.bindBuffer(this.gl.PIXEL_UNPACK_BUFFER, null);
		}
	}

	/**
	 * Binds the buffer that holds the bytes of the texture write at word `at` of the list, and
	 * returns their place in it. The first write of a round brings the bytes of those after it, up to
	 * word `end`. Returns -1, and binds nothing, for a write larger than a round, and for one that
	 * the round under way did not expect, as for a texture made in this frame. The caller then writes
	 * it straight from engine memory. Otherwise the caller unbinds the buffer.
	 */
	place(list: Uint32Array, at: number, end: number): number {
		while (this.next < this.count && (this.words[this.next] as number) < at) this.next++;
		if (this.next === this.count) this.fill(list, at, end);
		if (this.next === this.count || this.words[this.next] !== at) return -1;
		this.bind();
		return this.places[this.next++] as number;
	}

	/** Deletes the buffers. */
	destroy(): void {
		for (const kept of this.ring) {
			this.gl.deleteBuffer(kept.buffer);
			this.gpuMemory.addBuffers(-kept.size);
			kept.buffer = null;
			kept.size = 0;
		}
	}

	/** Starts a round with the write at word `at`, and brings the bytes of each write that fits. */
	private fill(list: Uint32Array, at: number, end: number): void {
		this.count = 0;
		this.next = 0;
		let total = 0;
		for (let i = at; i < end; ) {
			const header = list[i] as number;
			const length = header >>> 8;
			if (length === 0) break;
			if (
				(header & 0xff) === G.OP_WRITE_TEXTURE &&
				(i === at || this.host.rewrites(list[i + TEXTURE] as number))
			) {
				const place = (total + ALIGNMENT - 1) & -ALIGNMENT;
				const bytes = list[i + BYTES] as number;
				if (place + bytes > ROUND_BYTES) break;
				this.words[this.count] = i;
				this.places[this.count++] = place;
				total = place + bytes;
			}
			i += length;
		}
		if (this.count === 0) return;
		this.bind();
		// The buffer needs new storage when it is too small, and when a copy still reads it.
		const { size } = this.current;
		const larger = total > size ? Math.min(ROUND_BYTES, Math.max(total, 2 * size)) : size;
		if (this.used || larger > size) this.resize(larger);
		if (2 * total > size) this.current.idle = 0;
		this.used = true;
		for (let k = 0; k < this.count; k++) {
			const word = this.words[k] as number;
			this.host.write(
				this.places[k] as number,
				list[word + SOURCE] as number,
				list[word + BYTES] as number,
			);
		}
	}

	/** Gives the bound buffer new storage of `bytes`. */
	private resize(bytes: number): void {
		this.gl.bufferData(this.gl.PIXEL_UNPACK_BUFFER, bytes, this.gl.STREAM_DRAW);
		this.gpuMemory.addBuffers(bytes - this.current.size);
		this.current.size = bytes;
	}

	private bind(): void {
		this.current.buffer ??= this.gl.createBuffer();
		this.gl.bindBuffer(this.gl.PIXEL_UNPACK_BUFFER, this.current.buffer);
	}
}
