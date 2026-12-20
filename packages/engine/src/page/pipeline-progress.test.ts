import { describe, expect, test } from 'bun:test';
import { SLOT_COUNT, Slot } from '../shared/control';
import { PipelineProgress } from './pipeline-progress';

/** A start's slots and its frames, which the test steps by hand. */
function start(alreadyStarted = 0) {
	const slots = new Int32Array(SLOT_COUNT);
	slots[Slot.Running] = 1;
	slots[Slot.PipelinesStarted] = alreadyStarted;
	const reports: [number, number][] = [];
	let next: (() => void) | undefined;
	const progress = new PipelineProgress(
		slots,
		(done, total) => reports.push([done, total]),
		(tick) => {
			next = tick;
		},
	);
	const frame = () => {
		const tick = next;
		next = undefined;
		tick?.();
	};
	return { slots, reports, progress, frame };
}

describe('pipeline progress', () => {
	test('reports the built pipelines of those that started since the start', () => {
		const { slots, reports, progress, frame } = start(5);
		progress.start();
		frame();
		expect(reports).toEqual([]);
		slots[Slot.PipelinesStarted] = 9;
		slots[Slot.PipelinesPending] = 4;
		frame();
		slots[Slot.PipelinesPending] = 1;
		frame();
		// A frame with no change reports nothing.
		frame();
		slots[Slot.PipelinesStarted] = 12;
		slots[Slot.PipelinesPending] = 0;
		frame();
		expect(reports).toEqual([
			[0, 4],
			[3, 4],
			[7, 7],
		]);
	});

	test('never lowers the built count, and never passes the total', () => {
		const { slots, reports, progress, frame } = start();
		progress.start();
		slots[Slot.PipelinesStarted] = 4;
		slots[Slot.PipelinesPending] = 1;
		frame();
		// Speculative builds can raise the pending count past the started ones.
		slots[Slot.PipelinesPending] = 6;
		frame();
		expect(reports).toEqual([[3, 4]]);
	});

	test('finishes with every pipeline built once the scene settles, and stops with the engine', () => {
		const { slots, reports, progress, frame } = start();
		progress.start();
		slots[Slot.PipelinesStarted] = 3;
		slots[Slot.PipelinesPending] = 2;
		frame();
		progress.finish();
		expect(reports.at(-1)).toEqual([3, 3]);
		slots[Slot.PipelinesStarted] = 8;
		frame();
		expect(reports).toHaveLength(2);
		const other = start();
		other.progress.start();
		other.slots[Slot.Running] = 0;
		other.frame();
		other.slots[Slot.Running] = 1;
		other.slots[Slot.PipelinesStarted] = 2;
		other.frame();
		expect(other.reports).toEqual([]);
	});
});
