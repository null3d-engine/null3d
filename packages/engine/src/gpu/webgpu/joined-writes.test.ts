import { describe, expect, it } from 'bun:test';
import {
	JOINED_BUFFER_BYTES,
	JOINED_IDLE_MS,
	JOINED_WRITE_BYTES,
	JoinedWrites,
	TRY_EVERY,
} from './joined-writes';

/** A queue that keeps each write's target byte and a copy of its bytes. */
function recordingQueue() {
	const writes: { at: number; bytes: Uint8Array }[] = [];
	const queue = {
		writeBuffer(_target: GPUBuffer, at: number, data: BufferSource, from: number, size: number) {
			const bytes = ArrayBuffer.isView(data)
				? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
				: new Uint8Array(data);
			writes.push({ at, bytes: bytes.slice(from, from + size) });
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

	it('holds its buffer only from a joined run until a while passes with none', () => {
		const { memory } = pieces(1, JOINED_WRITE_BYTES);
		const { queue } = recordingQueue();
		let time = 0;
		const due: { at: number; callback: () => void }[] = [];
		const schedule = (callback: () => void, ms: number) => due.push({ at: time + ms, callback });
		/** Moves the clock to `to`, running each check that falls due on the way. */
		const advance = (to: number) => {
			for (
				let next = due.findIndex((d) => d.at <= to);
				next >= 0;
				next = due.findIndex((d) => d.at <= to)
			) {
				const [check] = due.splice(next, 1);
				time = check?.at ?? time;
				check?.callback();
			}
			time = to;
		};
		const joined = new JoinedWrites(schedule, () => time);
		expect(joined.heldBytes).toBe(0);
		const longRun = () => {
			joined.begin({} as GPUBuffer, 0, JOINED_WRITE_BYTES);
			joined.add(queue, memory, 64, JOINED_WRITE_BYTES);
		};
		// The first run goes up joined and the second in pieces, to time both routes. With no time
		// passing, both cost the same, and later runs go up joined.
		longRun();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		longRun();
		expect(joined.joins).toBe(false);
		// A joined run before the time passes starts the wait again.
		advance(JOINED_IDLE_MS - 1);
		longRun();
		advance(2 * JOINED_IDLE_MS - 2);
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		advance(2 * JOINED_IDLE_MS);
		expect(joined.heldBytes).toBe(0);
		expect(due).toHaveLength(0);
		// The next long run makes the buffer again, and schedules one check.
		longRun();
		longRun();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		expect(due).toHaveLength(1);
	});

	it('sends each long run by the route that the device takes faster, and the other now and then', () => {
		/** The routes that `2 + TRY_EVERY` runs take when each piece's own write costs `pieceMs`. */
		const routes = (pieceMs: number) => {
			const piece = JOINED_WRITE_BYTES / 4;
			const { memory, sources } = pieces(4, piece);
			let time = 0;
			// A joined write costs 1 ms, and each piece sent on its own costs `pieceMs`.
			const queue = {
				writeBuffer(_target: GPUBuffer, _at: number, data: BufferSource) {
					time += ArrayBuffer.isView(data) ? 1 : pieceMs;
				},
			} as unknown as GPUQueue;
			const joined = new JoinedWrites(
				() => {},
				() => time,
			);
			const taken: boolean[] = [];
			for (let run = 0; run < 2 + TRY_EVERY; run++) {
				joined.begin({} as GPUBuffer, 0, 4 * piece);
				taken.push(joined.joins);
				for (const source of sources) joined.add(queue, memory, source, piece);
			}
			return taken;
		};
		const tries = (cheaper: boolean) => [
			true,
			false,
			...Array<boolean>(TRY_EVERY - 1).fill(cheaper),
			!cheaper,
		];
		// Pieces at 1 ms each cost 4 ms a run against the joined write's 1 ms.
		expect(routes(1)).toEqual(tries(true));
		// Pieces at 0.1 ms each cost 0.4 ms a run.
		expect(routes(0.1)).toEqual(tries(false));
	});

	it('sends the pieces of a run that goes up in pieces in order, each to its place', () => {
		const piece = 300_000;
		const count = 20;
		const { memory, bytes, sources } = pieces(count, piece);
		const { queue, writes } = recordingQueue();
		const joined = new JoinedWrites(() => {});
		joined.begin({} as GPUBuffer, 0, count * piece);
		for (const source of sources) joined.add(queue, memory, source, piece);
		writes.length = 0;
		joined.begin({} as GPUBuffer, 512, count * piece);
		expect(joined.joins).toBe(false);
		for (const source of sources) joined.add(queue, memory, source, piece);
		expect(writes.map((write) => write.at)).toEqual(sources.map((_, k) => 512 + k * piece));
		for (const [k, source] of sources.entries())
			expect(writes[k]?.bytes).toEqual(bytes.subarray(source, source + piece));
	});

	it('refuses a piece past the end of its run', () => {
		const { memory } = pieces(2, 1024);
		const { queue } = recordingQueue();
		const joined = new JoinedWrites();
		joined.begin({} as GPUBuffer, 0, 1024);
		expect(() => joined.add(queue, memory, 64, 2048)).toThrow('runs past its run');
	});

	it("calls the page's timer as a plain function, as browsers require", () => {
		const pageTimer = globalThis.setTimeout;
		const calls: number[] = [];
		// Browsers refuse a timer call whose receiver is another object.
		globalThis.setTimeout = function (this: unknown, _callback: () => void, ms?: number) {
			if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
			calls.push(ms ?? 0);
			return 0;
		} as unknown as typeof setTimeout;
		try {
			new JoinedWrites().begin({} as GPUBuffer, 0, 2 * JOINED_WRITE_BYTES);
		} finally {
			globalThis.setTimeout = pageTimer;
		}
		expect(calls).toEqual([JOINED_IDLE_MS]);
	});
});
