// Digests of what the engine hands the GPU, for the ?digest=on test switch. Every thread mode must
// give the GPU the same commands and the same bytes, so the image tests compare these digests
// across modes byte for byte, apart from where engine memory happens to hold the bytes. A digest
// covers each command's words, and in place of each address in engine memory, a hash of the bytes
// there: the bytes that a buffer or texture write uploads, and the arrays that a draw of many
// ranges reads. The destination of a buffer read is left out, as it holds bytes the GPU writes.
//
// Frames that only load, while the setup's textures still upload, split their uploads by when each
// file finished decoding, which a thread mode may change. Their digests add up without order, so
// each upload counts once, whichever load frame held it.

import {
	OP_MULTI_DRAW_INDEXED,
	OP_READ_BUFFER,
	OP_WRITE_BUFFER,
	OP_WRITE_TEXTURE,
} from '../generated/gpu';

/** FNV-1a's start and its prime. */
const FNV_START = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** The second lane's start and multiplier, so that a digest holds 64 bits. */
const LANE_START = 0x9747b28c;
const LANE_PRIME = 0x5bd1e995;

/** A running hash of two 32-bit lanes. */
class Hash {
	a = FNV_START;
	b = LANE_START;

	word(value: number): void {
		this.a = Math.imul(this.a ^ value, FNV_PRIME) >>> 0;
		const b = Math.imul(this.b ^ value, LANE_PRIME);
		this.b = (b ^ (b >>> 15)) >>> 0;
	}

	/** Hashes `size` bytes from `at`, with the count first, and adds the result as one word. */
	bytes(bytes: Uint8Array, at: number, size: number): void {
		const inner = new Hash();
		inner.word(size);
		for (let k = at; k < at + size; k++) inner.word(bytes[k] as number);
		this.word(inner.a);
		this.word(inner.b);
	}

	get text(): string {
		return this.a.toString(16).padStart(8, '0') + this.b.toString(16).padStart(8, '0');
	}
}

/**
 * Hashes the commands of a draw list from word `start` up to `end`, the words of each command
 * with the bytes that its addresses point at in place of the addresses.
 */
function hashList(
	hash: Hash,
	words: Uint32Array,
	bytes: Uint8Array,
	start: number,
	end: number,
): void {
	for (let i = start; i < end; ) {
		const head = words[i] as number;
		const length = head >>> 8;
		if (length === 0) break;
		const op = head & 0xff;
		hash.word(head);
		for (let k = 1; k < length; k++) {
			const value = words[i + k] as number;
			if (op === OP_WRITE_BUFFER && k === 3) hash.bytes(bytes, value, words[i + 4] as number);
			else if (op === OP_WRITE_TEXTURE && k === 9)
				hash.bytes(bytes, value, words[i + 10] as number);
			else if (op === OP_MULTI_DRAW_INDEXED && k >= 2)
				hash.bytes(bytes, value, (words[i + 1] as number) * 4);
			else if (op === OP_READ_BUFFER && k === 4) hash.word(0);
			else hash.word(value);
		}
		i += length;
	}
}

/**
 * Changes the lowest bit of the first byte of the first buffer upload with bytes in a list, in
 * engine memory, so that the GPU receives other bytes. Returns false when the list uploads none.
 */
export function plantFault(
	words: Uint32Array,
	bytes: Uint8Array,
	start: number,
	end: number,
): boolean {
	for (let i = start; i < end; ) {
		const head = words[i] as number;
		const length = head >>> 8;
		if (length === 0) return false;
		if ((head & 0xff) === OP_WRITE_BUFFER && (words[i + 4] as number) > 0) {
			const at = words[i + 3] as number;
			bytes[at] = (bytes[at] as number) ^ 1;
			return true;
		}
		i += length;
	}
	return false;
}

/** The digest of one draw list's commands and the bytes they hand the GPU, as 16 hex digits. */
export function listDigest(
	words: Uint32Array,
	bytes: Uint8Array,
	start: number,
	end: number,
): string {
	const hash = new Hash();
	hashList(hash, words, bytes, start, end);
	return hash.text;
}

/**
 * The digests of the frames that one engine replays, in replay order: each drawn frame's own, and
 * the load frames' digests summed without order.
 */
export class FrameDigests {
	private readonly drawn: string[] = [];
	private loadA = 0;
	private loadB = 0;
	private loads = 0;

	/** Adds a replayed frame's list. */
	add(
		frame: number,
		draws: boolean,
		words: Uint32Array,
		bytes: Uint8Array,
		start: number,
		end: number,
	): void {
		if (draws) {
			this.drawn.push(`frame ${frame}: ${listDigest(words, bytes, start, end)}`);
			return;
		}
		const hash = new Hash();
		hashList(hash, words, bytes, start, end);
		this.loadA = (this.loadA + hash.a) >>> 0;
		this.loadB = (this.loadB + hash.b) >>> 0;
		this.loads++;
	}

	/**
	 * Every digest so far, then the capture's list: the drawn frames, the load frames' sum, and
	 * the list that the capture replays.
	 */
	take(
		capture: number,
		words: Uint32Array,
		bytes: Uint8Array,
		start: number,
		end: number,
	): string[] {
		const sum = this.loadA.toString(16).padStart(8, '0') + this.loadB.toString(16).padStart(8, '0');
		return [
			...this.drawn,
			`load frames: ${this.loads > 0 ? sum : 'none'}`,
			`capture of frame ${capture}: ${listDigest(words, bytes, start, end)}`,
		];
	}
}
