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
/** The frames after which a buffer far larger than any round among them gets smaller. */
export const SHRINK_FRAMES = 300;
/** The words of a texture write before its operands, and the operands that a round reads. */
const OPERANDS = 1;
const SOURCE = 8;
const BYTES = 9;

/** What the rounds ask of the backend. */
interface RewriteHost {
	/** True for a texture that takes its writes through a buffer, by its id. */
	rewrites(texture: number): boolean;
	/** Writes bytes of engine memory from `source` into the buffer bound at `target`. */
	write(target: number, offset: number, source: number, bytes: number): void;
}

/** The rounds of texture rewrites of each replayed frame. */
export class TextureRewrites {
	private readonly buffers: (WebGLBuffer | null)[] = new Array(RING).fill(null);
	private readonly sizes = new Array<number>(RING).fill(0);
	/** The ring's buffer of the replay under way, and whether a round has gone into it. */
	private slot = 0;
	private used = false;
	/** The word of each write of the round, in the order of the list, and its place in the buffer. */
	private words = new Int32Array(64);
	private places = new Int32Array(64);
	private count = 0;
	/** The first write of the round that the replay has not reached. */
	private next = 0;
	/** The largest round of the frames counted so far, and of the span of frames before them. */
	private largest = 0;
	private lastLargest = ROUND_BYTES;
	private frames = 0;

	constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly gpuMemory: GpuMemory,
		private readonly host: RewriteHost,
	) {}

	/** Starts a replayed frame, in the next buffer of the ring. */
	begin(): void {
		this.slot = (this.slot + 1) % RING;
		this.used = false;
		this.count = 0;
		this.next = 0;
		if (++this.frames === SHRINK_FRAMES) {
			this.frames = 0;
			this.lastLargest = this.largest;
			this.largest = 0;
		}
		// A scene that loads writes far more than it does later, so its room goes back. A size within
		// twice of the need stays, as a need that swings would otherwise move the buffer again and
		// again.
		const need = Math.max(this.largest, this.lastLargest);
		if ((this.sizes[this.slot] as number) > 2 * need) {
			this.bind();
			this.resize(need);
			this.gl.bindBuffer(this.gl.PIXEL_UNPACK_BUFFER, null);
		}
	}

	/**
	 * Binds the buffer that holds the bytes of the texture write at word `at` of the list, and
	 * returns their place in it. The first write of a round brings the bytes of those after it, up to
	 * word `end`. Returns -1, and binds nothing, for a write that the round under way did not expect,
	 * as for a texture made in this frame: the caller then writes it straight from engine memory. The
	 * caller unbinds the buffer.
	 */
	place(list: Uint32Array, at: number, end: number): number {
		while (this.next < this.count && (this.words[this.next] as number) < at) this.next++;
		if (this.next === this.count) this.fill(list, at, end);
		else if (this.words[this.next] !== at) return -1;
		else this.bind();
		return this.places[this.next++] as number;
	}

	/** Puts one piece of a write that is larger than a round into the buffer, as a round of its own. */
	placeAlone(source: number, bytes: number): void {
		this.count = 0;
		this.next = 0;
		this.startRound(bytes);
		this.host.write(this.gl.PIXEL_UNPACK_BUFFER, 0, source, bytes);
	}

	/** Deletes the buffers. */
	destroy(): void {
		for (let slot = 0; slot < RING; slot++) {
			const buffer = this.buffers[slot];
			if (buffer) this.gl.deleteBuffer(buffer);
			this.buffers[slot] = null;
			this.gpuMemory.addBuffers(-(this.sizes[slot] as number));
			this.sizes[slot] = 0;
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
			const a = i + OPERANDS;
			if (
				(header & 0xff) === G.OP_WRITE_TEXTURE &&
				(i === at || this.host.rewrites(list[a] as number))
			) {
				const place = Math.ceil(total / ALIGNMENT) * ALIGNMENT;
				const bytes = list[a + BYTES] as number;
				if (place + bytes > ROUND_BYTES) break;
				this.push(i, place);
				total = place + bytes;
			}
			i += length;
		}
		this.startRound(total);
		for (let k = 0; k < this.count; k++) {
			const a = (this.words[k] as number) + OPERANDS;
			this.host.write(
				this.gl.PIXEL_UNPACK_BUFFER,
				this.places[k] as number,
				list[a + SOURCE] as number,
				list[a + BYTES] as number,
			);
		}
	}

	/** Adds a write to the round. */
	private push(word: number, place: number): void {
		if (this.count === this.words.length) {
			const [words, places] = [this.words, this.places];
			this.words = new Int32Array(2 * words.length);
			this.places = new Int32Array(2 * words.length);
			this.words.set(words);
			this.places.set(places);
		}
		this.words[this.count] = word;
		this.places[this.count++] = place;
	}

	/** Binds the frame's buffer with room for `bytes`, none of which a copy still reads. */
	private startRound(bytes: number): void {
		this.bind();
		const size = this.sizes[this.slot] as number;
		if (bytes > size) this.resize(Math.min(ROUND_BYTES, Math.max(bytes, 2 * size)));
		else if (this.used) this.resize(size);
		this.used = true;
		this.largest = Math.max(this.largest, bytes);
	}

	/** Gives the bound buffer new storage of `bytes`. */
	private resize(bytes: number): void {
		this.gl.bufferData(this.gl.PIXEL_UNPACK_BUFFER, bytes, this.gl.STREAM_DRAW);
		this.gpuMemory.addBuffers(bytes - (this.sizes[this.slot] as number));
		this.sizes[this.slot] = bytes;
	}

	private bind(): void {
		this.buffers[this.slot] ??= this.gl.createBuffer();
		this.gl.bindBuffer(this.gl.PIXEL_UNPACK_BUFFER, this.buffers[this.slot] as WebGLBuffer);
	}
}
