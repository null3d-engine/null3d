import { describe, expect, it } from 'bun:test';
import {
	JOINED_BUFFER_BYTES,
	JOINED_IDLE_SUBMITS,
	JOINED_WRITE_BYTES,
	JoinedWrites,
} from './joined-writes';

/** A queue that keeps each write's target byte and a copy of its bytes. */
function recordingQueue() {
	const writes: { at: number; bytes: Uint8Array }[] = [];
	const queue = {
		writeBuffer(_target: GPUBuffer, at: number, data: Uint8Array, from: number, size: number) {
			writes.push({ at, bytes: data.slice(from, from + size) });
		},
	} as unknown as GPUQueue;
	return { queue, writes };
}

/** Memory whose bytes count up, and the start of each of `count` pieces of `piece` bytes in it. */
function pieces(count: number, piece: number) {
	const memory = new ArrayBuffer(count * piece + 64);
	const bytes = new Uint8Array(memory);
	for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + (i >> 9)) & 0xff;
	// The pieces lie in memory in the reverse order, as blocks of the core's arena may.
	const sources = Array.from({ length: count }, (_, k) => 64 + (count - 1 - k) * piece);
	return { memory, bytes, sources };
}

/** Joins a run of pieces to a buffer from byte `offset`, and returns the writes it sent. */
function join(count: number, piece: number, offset: number) {
	const { memory, bytes, sources } = pieces(count, piece);
	const { queue, writes } = recordingQueue();
	const joined = new JoinedWrites();
	joined.begin({} as GPUBuffer, offset, count * piece);
	for (const source of sources) joined.add(queue, memory, source, piece);
	const expected = new Uint8Array(count * piece);
	for (const [k, source] of sources.entries())
		expected.set(bytes.subarray(source, source + piece), k * piece);
	return { writes, expected };
}

describe('JoinedWrites', () => {
	it('sends a run of the shortest joined length as one write of the pieces in order', () => {
		const piece = 256 * 1024;
		const { writes, expected } = join(JOINED_WRITE_BYTES / piece, piece, 1024);
		expect(writes.map((write) => write.at)).toEqual([1024]);
		expect(writes[0]?.bytes).toEqual(expected);
	});

	it('splits a longer run into writes of at least the shortest length, with no gap, and pieces that cross a write', () => {
		// Pieces that do not divide the joined length, so some cross from one write into the next.
		const piece = 300_000;
		const count = 40;
		const { writes, expected } = join(count, piece, 0);
		const lengths = writes.map((write) => write.bytes.length);
		expect(lengths.every((length) => length >= JOINED_WRITE_BYTES)).toBe(true);
		expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(count * piece);
		let at = 0;
		for (const write of writes) {
			expect(write.at).toBe(at);
			expect(write.bytes).toEqual(expected.subarray(at, at + write.bytes.length));
			at += write.bytes.length;
		}
		// The last write takes the whole rest, never a short tail: 12 MB is one write of 4 MiB and
		// one of the rest.
		expect(lengths).toEqual([JOINED_WRITE_BYTES, count * piece - JOINED_WRITE_BYTES]);
	});

	it('holds its buffer only from a long run until enough submits pass with none', () => {
		const { memory } = pieces(1, JOINED_WRITE_BYTES);
		const { queue } = recordingQueue();
		const joined = new JoinedWrites();
		expect(joined.heldBytes).toBe(0);
		const longRun = () => {
			joined.begin({} as GPUBuffer, 0, JOINED_WRITE_BYTES);
			joined.add(queue, memory, 64, JOINED_WRITE_BYTES);
		};
		longRun();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		for (let k = 1; k < JOINED_IDLE_SUBMITS; k++) joined.submitted();
		// A long run before the last idle submit starts the count again.
		longRun();
		for (let k = 1; k < JOINED_IDLE_SUBMITS; k++) joined.submitted();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		joined.submitted();
		expect(joined.heldBytes).toBe(0);
		// The next long run makes the buffer again.
		longRun();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
	});

	it('refuses a piece past the end of its run', () => {
		const { memory } = pieces(2, 1024);
		const { queue } = recordingQueue();
		const joined = new JoinedWrites();
		joined.begin({} as GPUBuffer, 0, 1024);
		expect(() => joined.add(queue, memory, 64, 2048)).toThrow('runs past its run');
	});
});
