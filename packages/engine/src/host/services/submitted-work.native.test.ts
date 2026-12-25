// The native report of finished GPU work: one callback on the queue, shared by all that ask it.
import { describe, expect, it } from 'bun:test';
import { workDoneRequester } from './submitted-work.native';

/** A native queue that answers its requests when the test says so. */
function nativeQueue() {
	let observer: (() => void) | undefined;
	const counts = { observes: 0, requests: 0 };
	const queue = {
		observeWorkDone(callback: () => void) {
			counts.observes++;
			observer = callback;
		},
		requestWorkDone() {
			counts.requests++;
		},
		onSubmittedWorkDone() {
			throw new Error('the native report asked for a promise');
		},
	};
	return { queue: queue as unknown as GPUQueue, counts, finish: () => observer?.() };
}

describe('the native report of finished GPU work', () => {
	it('gives each asker of a shared queue its own answers, in the order of the requests', () => {
		const { queue, counts, finish } = nativeQueue();
		const answers: string[] = [];
		const first = workDoneRequester(queue, () => answers.push('first'));
		const second = workDoneRequester(queue, () => answers.push('second'));
		expect(counts.observes).toBe(1);
		first();
		second();
		second();
		first();
		expect(counts.requests).toBe(4);
		expect(answers).toEqual([]);
		for (let i = 0; i < 4; i++) finish();
		expect(answers).toEqual(['first', 'second', 'second', 'first']);
	});

	it('keeps the order while more requests wait than it first has room for', () => {
		const { queue, finish } = nativeQueue();
		const answers: number[] = [];
		const asks = Array.from({ length: 20 }, (_, i) =>
			workDoneRequester(queue, () => answers.push(i)),
		);
		// Some answers first, so that the waiting requests wrap around the end of the room.
		for (const ask of asks.slice(0, 5)) ask();
		for (let i = 0; i < 5; i++) finish();
		for (const ask of asks) ask();
		for (let i = 0; i < 20; i++) finish();
		expect(answers.slice(5)).toEqual(Array.from({ length: 20 }, (_, i) => i));
	});

	it('ignores an answer that nothing asked for', () => {
		const { queue, finish } = nativeQueue();
		let answers = 0;
		workDoneRequester(queue, () => answers++);
		finish();
		expect(answers).toBe(0);
	});
});
