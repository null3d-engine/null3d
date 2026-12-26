import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	jest,
	spyOn,
} from 'bun:test';
import { READ_FAILED } from '../../shared/control';
import { MemoryViews } from '../../shared/memory-views';
import { ReadSink } from '../readback';
import { BufferReads } from './buffer-reads';
import { LONG_CALL_MS, READ_TRIES, RETRY_MS } from './mapped';

const scope = globalThis as { GPUMapMode?: unknown };
beforeAll(() => {
	scope.GPUMapMode = { READ: 1 };
});
afterAll(() => {
	delete scope.GPUMapMode;
});

/** Lets the promises that are settled run what waits for them. */
const settle = async () => {
	for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

/** What fails: the map, the call for its bytes, or those bytes, which come back empty. */
type Step = 'mapAsync' | 'getMappedRange' | 'an empty range';

/** A buffer of four bytes whose map, or whose mapped bytes, fail the first `failures` times. */
function failing(step: Step, failures: number) {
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
			return fails('an empty range') ? new ArrayBuffer(0) : Uint8Array.of(1, 2, 3, 4).buffer;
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
	return { sink, slot: () => slots[SLOT] };
}

describe('BufferReads', () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	for (const step of ['mapAsync', 'getMappedRange', 'an empty range'] as const) {
		it(`asks again a little later after ${step} fails, with no new frame`, async () => {
			const reads = new BufferReads();
			const { sink, slot } = engineMemory();
			const { buffer, calls } = failing(step, 1);
			reads.add(buffer, 0, 4, 2, SLOT);
			reads.start(sink);
			await settle();
			// The failure ends nothing, and the slot waits.
			expect([calls.maps, slot()]).toEqual([1, 0]);
			jest.advanceTimersByTime(RETRY_MS);
			await settle();
			expect([...sink.bytes.subarray(0, 8)]).toEqual([0, 0, 1, 2, 3, 4, 0, 0]);
			expect([calls.maps, slot()]).toEqual([2, 1]);
			// Each map that came through is undone, so the core may use the buffer again.
			expect(calls.unmaps).toBe(step === 'mapAsync' ? 1 : 2);
		});

		it(`gives a read up where ${step} fails each time, and marks its slot`, async () => {
			const warn = spyOn(console, 'warn').mockImplementation(() => {});
			try {
				const reads = new BufferReads();
				const { sink, slot } = engineMemory();
				const { buffer, calls } = failing(step, Number.POSITIVE_INFINITY);
				reads.add(buffer, 0, 4, 0, SLOT);
				reads.start(sink);
				for (let again = 0; again < READ_TRIES + 2; again++) {
					await settle();
					jest.advanceTimersByTime(RETRY_MS);
				}
				expect([calls.maps, slot(), warn.mock.calls.length]).toEqual([READ_TRIES, READ_FAILED, 1]);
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
			for (const [held, maps, ends] of [
				[LONG_CALL_MS, 2, 1],
				[LONG_CALL_MS + 1, 1, READ_FAILED],
			] as const) {
				const reads = new BufferReads();
				const { sink, slot } = engineMemory();
				const { buffer, calls } = failing('getMappedRange', 1);
				const give = buffer.getMappedRange;
				buffer.getMappedRange = () => {
					now += held;
					return give.call(buffer);
				};
				reads.add(buffer, 0, 4, 0, SLOT);
				reads.start(sink);
				await settle();
				jest.advanceTimersByTime(RETRY_MS);
				await settle();
				expect([held, calls.maps, slot()]).toEqual([held, maps, ends]);
			}
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			clock.mockRestore();
			warn.mockRestore();
		}
	});

	it('tries no read again whose buffer was destroyed while it mapped or waited', async () => {
		for (const destroyed of ['while it maps', 'while it waits']) {
			const reads = new BufferReads();
			const { sink, slot } = engineMemory();
			const { buffer, calls } = failing('getMappedRange', 1);
			reads.add(buffer, 0, 4, 0, SLOT);
			reads.start(sink);
			if (destroyed === 'while it waits') await settle();
			reads.drop(buffer);
			await settle();
			jest.advanceTimersByTime(RETRY_MS);
			await settle();
			expect([destroyed, calls.maps, slot()]).toEqual([destroyed, 1, 0]);
		}
	});
});
