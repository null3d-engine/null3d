import { describe, expect, it } from 'bun:test';
import { MemoryViews } from '../../shared/memory-views';
import {
	CELL_BYTES,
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

/** A queue that takes each write in no time and keeps nothing. */
const silentQueue = { writeBuffer() {} } as unknown as GPUQueue;

/** Sends the pieces that start at `sources`, each `piece` bytes long, as one joined run. */
function sendJoined(
	joined: JoinedWrites,
	memory: ArrayBufferLike,
	sources: readonly number[],
	piece: number,
	queue = silentQueue,
) {
	do {
		joined.begin({} as GPUBuffer, 0, sources.length * piece);
		for (const source of sources) joined.add(queue, memory, source, piece);
	} while (!joined.joins);
}

/** Sends pieces, each from its place and with its length, as a run of `total` bytes. */
function sendList(
	memory: ArrayBufferLike,
	list: readonly (readonly [at: number, size: number])[],
	total: number,
) {
	const { queue, writes } = recordingQueue();
	const joined = new JoinedWrites(() => {});
	joined.begin({} as GPUBuffer, 0, total);
	for (const [at, size] of list) joined.add(queue, memory, at, size);
	return writes;
}

/** The arrays that `joined` keeps over `buffer`, in its properties and in its lists. */
const viewsOf = (joined: JoinedWrites, buffer: ArrayBufferLike) =>
	Object.values(joined)
		.flatMap((value) => (value instanceof Map ? [...value.values()] : [value]))
		.filter((value) => value === buffer || (ArrayBuffer.isView(value) && value.buffer === buffer));

describe('JoinedWrites', () => {
	it('copies pieces of any length from any place in order', () => {
		const memory = new ArrayBuffer(32 * CELL_BYTES);
		const bytes = new Uint8Array(memory);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + (i >> 9)) & 0xff;
		// Shorter and longer than a cell, at its edges, over them, and at the memory's own ends.
		const places = [
			[0, CELL_BYTES],
			[bytes.length - 8, 8],
			[5 * CELL_BYTES - 4, 8],
			[3 * CELL_BYTES + 12, 100],
			[7 * CELL_BYTES, 3 * CELL_BYTES],
			[2 * CELL_BYTES - 12, 4 * CELL_BYTES + 4],
			[bytes.length - CELL_BYTES - 4, CELL_BYTES + 4],
			[9 * CELL_BYTES + 4, CELL_BYTES - 4],
		] as const;
		const list = Array.from({ length: 160 }, (_, k) => places[(k * 3) % 8] as (typeof places)[0]);
		const expected = Buffer.concat(list.map(([at, size]) => bytes.subarray(at, at + size)));
		expect(expected.length).toBeGreaterThan(2 * JOINED_WRITE_BYTES);
		const writes = sendList(memory, list, expected.length);
		expect(writes.length).toBeGreaterThan(1);
		expect(Buffer.concat(writes.map((write) => write.bytes)).equals(expected)).toBe(true);
	});

	it('copies the longest write to its last byte', () => {
		// One write, just under twice the shortest one, whose last pieces start inside a cell.
		const total = 2 * JOINED_WRITE_BYTES - 4;
		const memory = new ArrayBuffer(4 * CELL_BYTES);
		const bytes = new Uint8Array(memory);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + (i >> 9)) & 0xff;
		const piece = 1020;
		const list = Array.from(
			{ length: Math.ceil(total / piece) },
			(_, k) => [(k * 5004) % (3 * CELL_BYTES), Math.min(piece, total - k * piece)] as const,
		);
		const expected = Buffer.concat(list.map(([at, size]) => bytes.subarray(at, at + size)));
		const writes = sendList(memory, list, total);
		expect(writes).toHaveLength(1);
		expect(expected.equals(writes[0]?.bytes as Uint8Array)).toBe(true);
	});

	it('refuses a piece that runs past the end of the memory', () => {
		const memory = new ArrayBuffer(CELL_BYTES);
		for (const at of [CELL_BYTES, CELL_BYTES - 64])
			expect(() => sendList(memory, [[at, 128]], JOINED_WRITE_BYTES)).toThrow(RangeError);
	});

	// This sees views, fractions in fields and clock readings. Bun cannot count an object that is
	// soon dropped, or a number that the browser makes an object of. `bun run bench:allocation --gpu
	// webgpu` on a computer with a GPU, without CI set, proves that a frame makes none of them.
	it('makes no view, keeps no fraction and rarely reads the clock in runs that repeat', () => {
		const piece = 256 * 1024;
		const count = 20;
		// Blocks of the core's arena, each behind the few bytes that the heap keeps before it.
		const memory = new ArrayBuffer((count + 1) * (piece + 16));
		let reads = 0;
		let time = 0;
		const joined = new JoinedWrites(
			() => {},
			() => {
				reads++;
				return time;
			},
		);
		// A joined run is the cheaper one, by far more than its length changes its cost.
		const queue = {
			writeBuffer() {
				time += joined.joins ? 0.37 : 0.73;
			},
		} as unknown as GPUQueue;
		/** A frame whose first piece starts `first` bytes into its block, so the writes split anew. */
		const frame = (first: number) => {
			joined.begin({} as GPUBuffer, 0, count * piece - first);
			for (let k = 0; k < count; k++) {
				const cut = k === 0 ? first : 0;
				joined.add(queue, memory, 16 + k * (piece + 16) + cut, piece - cut);
			}
		};
		for (let k = 0; k < 2 * TRY_EVERY; k++) frame(0);
		reads = 0;
		const Plain = globalThis.Uint8Array;
		const { subarray } = Plain.prototype;
		let made = 0;
		Plain.prototype.subarray = function (this: Uint8Array, ...args) {
			made++;
			return subarray.apply(this, args);
		} as typeof subarray;
		globalThis.Uint8Array = new Proxy(Plain, {
			construct(type, args) {
				made++;
				return Reflect.construct(type, args);
			},
		});
		try {
			for (let k = 0; k < 4 * TRY_EVERY; k++) frame(k * 20);
		} finally {
			globalThis.Uint8Array = Plain;
			Plain.prototype.subarray = subarray;
		}
		expect(made).toBe(0);
		// Two runs in each TRY_EVERY take a reading at their start and one at their end.
		expect(reads).toBe(4 * 2 * 2);
		const numbers = Object.entries(joined).filter(([, value]) => typeof value === 'number');
		expect(numbers.length).toBeGreaterThan(0);
		expect(numbers.filter(([, value]) => !Number.isInteger(value))).toEqual([]);
	});

	it('drops its views of the memory when it grows, and with the joining buffer', () => {
		const memory = new WebAssembly.Memory({ initial: 80, maximum: 100, shared: true });
		const views = new MemoryViews(memory);
		const due: (() => void)[] = [];
		const joined = new JoinedWrites(
			(callback) => due.push(callback),
			() => 0,
		);
		joined.watchMemory(views);
		const piece = JOINED_WRITE_BYTES / 4;
		const sources = [0, 1, 2, 3].map((k) => 64 + k * piece);
		const old = views.heap(Uint8Array).buffer;
		sendJoined(joined, old, sources, piece);
		expect(viewsOf(joined, old).length).toBeGreaterThan(1);
		memory.grow(4);
		// The replay's own read of the memory sees the growth.
		const { buffer } = views.heap(Uint8Array);
		expect(viewsOf(joined, old)).toEqual([]);
		const { queue, writes } = recordingQueue();
		views.heap(Uint8Array).fill(9);
		sendJoined(joined, buffer, sources, piece, queue);
		expect(writes[0]?.bytes.every((byte) => byte === 9)).toBe(true);
		expect(viewsOf(joined, buffer).length).toBeGreaterThan(1);
		while (joined.heldBytes > 0) due.shift()?.();
		expect(viewsOf(joined, buffer)).toEqual([]);
	});

	it('reads the memory that a call gives, though nobody told of a growth', () => {
		const joined = new JoinedWrites(() => {});
		const source = [0];
		const first = new ArrayBuffer(JOINED_WRITE_BYTES);
		sendJoined(joined, first, source, JOINED_WRITE_BYTES);
		const second = new Uint8Array(JOINED_WRITE_BYTES).fill(5);
		const { queue, writes } = recordingQueue();
		sendJoined(joined, second.buffer, source, JOINED_WRITE_BYTES, queue);
		expect(writes.at(-1)?.bytes).toEqual(second);
		expect(viewsOf(joined, first)).toEqual([]);
	});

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

	it('follows a change of speed within a round of tries, and lets one odd run pass', () => {
		const piece = JOINED_WRITE_BYTES / 4;
		const { memory, sources } = pieces(4, piece);
		/** Runs whose routes cost `ms` each, joined and in pieces, and whether each went up joined. */
		const device = () => {
			const ms = { joined: 1, pieces: 10 };
			let time = 0;
			const queue = {
				writeBuffer() {
					time += joined.joins ? ms.joined : ms.pieces / 4;
				},
			} as unknown as GPUQueue;
			const joined = new JoinedWrites(
				() => {},
				() => time,
			);
			const run = (count: number) =>
				Array.from({ length: count }, () => {
					joined.begin({} as GPUBuffer, 0, 4 * piece);
					for (const source of sources) joined.add(queue, memory, source, piece);
					return joined.joins;
				});
			return { ms, run };
		};
		const changes = [
			[1, 30, 10, 10],
			[1, 3, 2, 2],
			[1, 1, 10, 0.5],
			[10, 10, 30, 1],
			[30, 1, 10, 10],
		] as const;
		for (const [joinedBefore, joinedAfter, piecesBefore, piecesAfter] of changes)
			for (let phase = 0; phase < TRY_EVERY; phase++) {
				const { ms, run } = device();
				Object.assign(ms, { joined: joinedBefore, pieces: piecesBefore });
				run(2 * TRY_EVERY + phase);
				Object.assign(ms, { joined: joinedAfter, pieces: piecesAfter });
				run(TRY_EVERY + 2);
				const later = run(2 * TRY_EVERY);
				const right = later.filter((joins) => joins === joinedAfter <= piecesAfter);
				expect(right.length, `${joinedAfter} against ${piecesAfter}`).toBe(2 * TRY_EVERY - 2);
			}
		for (let phase = 0; phase < TRY_EVERY; phase++) {
			const { ms, run } = device();
			run(2 * TRY_EVERY + phase);
			ms.joined = 60;
			run(1);
			ms.joined = 1;
			const slow = () => run(4 * TRY_EVERY).filter((joins) => !joins).length;
			expect(slow()).toBeLessThanOrEqual(4);
			// One quick run in pieces costs one more, which shifts the last try past these runs.
			ms.pieces = 0.4;
			run(1);
			ms.pieces = 10;
			expect(slow()).toBeLessThanOrEqual(4);
		}
	});

	it('holds no memory once destroyed, and stops its timer', async () => {
		const timers: unknown[] = [];
		const joined = new JoinedWrites(
			(callback, ms) => setTimeout(callback, ms),
			() => 0,
			(timer) => {
				timers.push(timer);
				clearTimeout(timer as Timer);
			},
		);
		const upload = () => {
			const memory = new ArrayBuffer(JOINED_WRITE_BYTES);
			sendJoined(joined, memory, [0], JOINED_WRITE_BYTES);
			return new WeakRef(memory);
		};
		const memory = upload();
		joined.destroy();
		expect(timers).toHaveLength(1);
		expect(timers[0]).toBeDefined();
		expect(joined.heldBytes).toBe(0);
		for (let tries = 0; tries < 50 && memory.deref(); tries++) {
			await Bun.sleep(1);
			Bun.gc(true);
		}
		expect(memory.deref()).toBeUndefined();
		// Nothing is left to stop, and a later run starts as the first one does.
		joined.destroy();
		expect(timers).toHaveLength(1);
		upload();
		expect(joined.heldBytes).toBe(JOINED_BUFFER_BYTES);
		joined.destroy();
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
