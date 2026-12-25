import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { MemoryViews } from '../../shared/memory-views';
import { ReadSink } from '../readback';
import { BufferReads, LONG_CALL_MS, READ_TRIES } from './buffer-reads';

const scope = globalThis as { GPUMapMode?: unknown };
beforeAll(() => {
	scope.GPUMapMode = { READ: 1 };
});
afterAll(() => {
	delete scope.GPUMapMode;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A buffer of four bytes whose map, or whose mapped bytes, fail the first `failures` times. */
function failing(step: 'mapAsync' | 'getMappedRange', failures: number) {
	const calls = { maps: 0, unmaps: 0 };
	let left = failures;
	const fails = (at: string) => at === step && left-- > 0;
	const buffer = {
		mapAsync() {
			calls.maps++;
			return fails('mapAsync')
				? Promise.reject(new DOMException('map failed', 'OperationError'))
				: Promise.resolve();
		},
		getMappedRange() {
			if (fails('getMappedRange'))
				throw new DOMException('getMappedRange failed', 'OperationError');
			return Uint8Array.of(1, 2, 3, 4).buffer;
		},
		unmap: () => calls.unmaps++,
	} as unknown as GPUBuffer;
	return { buffer, calls };
}

/** The slot that the reads of these tests raise. */
const SLOT = 3;

/** A sink of a page of engine memory, with its control slots. */
function engineMemory() {
	const slots = new Int32Array(4);
	const sink = new ReadSink(new MemoryViews(new WebAssembly.Memory({ initial: 1 })), slots);
	return { sink, raised: () => slots[SLOT] };
}

describe('BufferReads', () => {
	for (const step of ['mapAsync', 'getMappedRange'] as const) {
		it(`asks again with the next frame after ${step} fails, then reads the bytes`, async () => {
			const reads = new BufferReads();
			const { sink, raised } = engineMemory();
			const { buffer, calls } = failing(step, 1);
			reads.add(buffer, 0, 4, 2, SLOT);
			reads.start(sink);
			await settle();
			// The failure ends nothing, and the slot waits.
			expect([calls.maps, raised()]).toEqual([1, 0]);
			reads.start(sink);
			await settle();
			expect([...sink.bytes.subarray(0, 8)]).toEqual([0, 0, 1, 2, 3, 4, 0, 0]);
			expect([calls.maps, raised()]).toEqual([2, 1]);
			// Each map that came through is undone, so the core may use the buffer again.
			expect(calls.unmaps).toBe(step === 'mapAsync' ? 1 : 2);
		});

		it(`gives a read up with a warning where ${step} fails each time`, async () => {
			const warn = spyOn(console, 'warn').mockImplementation(() => {});
			try {
				const reads = new BufferReads();
				const { sink, raised } = engineMemory();
				const { buffer, calls } = failing(step, Number.POSITIVE_INFINITY);
				reads.add(buffer, 0, 4, 0, SLOT);
				for (let frame = 0; frame < READ_TRIES + 2; frame++) {
					reads.start(sink);
					await settle();
				}
				expect([calls.maps, raised(), warn.mock.calls.length]).toEqual([READ_TRIES, 0, 1]);
			} finally {
				warn.mockRestore();
			}
		});
	}

	it('gives a read up at once after a failed call that held the thread for long', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		let now = 0;
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			for (const [held, maps] of [
				[LONG_CALL_MS, 2],
				[LONG_CALL_MS + 1, 1],
			] as const) {
				const reads = new BufferReads();
				const { sink, raised } = engineMemory();
				const { buffer, calls } = failing('getMappedRange', 1);
				const give = buffer.getMappedRange;
				buffer.getMappedRange = () => {
					now += held;
					return give.call(buffer);
				};
				reads.add(buffer, 0, 4, 0, SLOT);
				for (let frame = 0; frame < READ_TRIES; frame++) {
					reads.start(sink);
					await settle();
				}
				expect([held, calls.maps, raised()]).toEqual([held, maps, maps - 1]);
			}
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			clock.mockRestore();
			warn.mockRestore();
		}
	});

	it('tries no read again whose buffer was destroyed while it mapped', async () => {
		const reads = new BufferReads();
		const { sink } = engineMemory();
		const { buffer, calls } = failing('getMappedRange', 1);
		reads.add(buffer, 0, 4, 0, SLOT);
		reads.start(sink);
		reads.drop(buffer);
		await settle();
		reads.start(sink);
		await settle();
		expect(calls.maps).toBe(1);
	});
});
