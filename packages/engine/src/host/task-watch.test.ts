import { afterEach, describe, expect, test } from 'bun:test';
import { countTask, runningTasks, watchTasks } from './task-watch.ts';

describe("the count of a game's tasks", () => {
	afterEach(() => watchTasks());

	test('holds each task until it has answered, and leaves a failure for the caller', async () => {
		const seen: number[] = [];
		let pack: (bytes: string) => void = () => {};
		const good = countTask(new Promise<string>((done) => (pack = done)));
		const bad = countTask(Promise.reject(new Error('the disk is full')));
		expect(runningTasks()).toBe(2);
		watchTasks(() => seen.push(runningTasks()));
		await expect(bad).rejects.toThrow('the disk is full');
		expect(seen).toEqual([1]);
		pack('packed');
		expect(await good).toBe('packed');
		expect(seen).toEqual([1, 0]);
	});
});
