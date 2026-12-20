// The native control of the job workers, which goes through the host and no shared word.
import { afterEach, describe, expect, it } from 'bun:test';
import { controlViews, createControlBuffer, Slot } from '../../shared/control';
import { stopJobWorkers, waitForJobWorkersToLeave, yieldJobWorkers } from './job-workers.native';

/** Installs `hooks` as the native host, and returns an engine whose shared words name a job system. */
function engine(hooks: Record<string, unknown>) {
	(globalThis as Record<string, unknown>).__null3dHost = hooks;
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
	const { slots } = controlViews(createControlBuffer(true));
	Atomics.store(slots, Slot.JobsWakeAddress, 64);
	Atomics.store(slots, Slot.JobsStopAddress, 70);
	Atomics.store(slots, Slot.JobsYieldAddress, 72);
	const untouched = () => new Uint8Array(memory.buffer).every((byte) => byte === 0);
	return { memory, slots, untouched };
}

describe('the native control of the job workers', () => {
	afterEach(() => {
		Reflect.deleteProperty(globalThis, '__null3dHost');
	});

	it('yields through the host and ends the yield once', () => {
		const yielded: boolean[] = [];
		const { memory, slots, untouched } = engine({
			setJobWorkersYielded: (value: boolean) => yielded.push(value) > 0,
		});
		const end = yieldJobWorkers(memory, slots);
		expect(yielded).toEqual([true]);
		end();
		end();
		expect(yielded).toEqual([true, false]);
		expect(untouched()).toBe(true);
	});

	it('stops through the control block without writing the shared words', () => {
		let stops = 0;
		const { memory, slots, untouched } = engine({
			stopJobWorkersThroughControlBlock: () => ++stops > 0,
		});
		stopJobWorkers(memory, slots);
		expect(stops).toBe(1);
		expect(untouched()).toBe(true);
	});

	it('waits for no job worker, because native threads keep no serving count', () => {
		const { slots } = engine({});
		Atomics.store(slots, Slot.JobsServing, 1);
		expect(waitForJobWorkersToLeave(slots, 1)).toBe(true);
	});
});
