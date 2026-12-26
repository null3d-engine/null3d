import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { ENDLESS_BUILD_MS, RunningBuilds, STUCK_BUILD_MS } from './running-builds';

describe('RunningBuilds', () => {
	afterEach(() => {
		(performance.now as unknown as { mockRestore?: () => void }).mockRestore?.();
	});

	it('counts the builds that run until none has ended for a stuck build time', () => {
		let now = 1000;
		spyOn(performance, 'now').mockImplementation(() => now);
		const builds = new RunningBuilds();
		// A queue of three builds that the browser runs one after another, 2 s each.
		const queue = [builds.start(), builds.start(), builds.start()];
		for (const token of queue.slice(0, 2)) {
			now += 2000;
			expect(builds.compiling()).toBe(builds.size);
			builds.end(token);
		}
		// Each build that ended started the wait again, so the last still counts, 4 s in.
		now += 2000;
		expect([builds.size, builds.compiling()]).toEqual([1, 1]);
		// It then runs on with none ending, so it counts as stuck.
		now += STUCK_BUILD_MS - 2000;
		expect([builds.size, builds.compiling()]).toEqual([1, 0]);
		builds.end(queue[2] as number);
		expect(builds.size).toBe(0);
		// A build that starts after none ran waits afresh.
		now += 10_000;
		builds.start();
		expect(builds.compiling()).toBe(1);
	});

	it('expects an end of builds that count as stuck, until they took too long for any browser', () => {
		let now = 1000;
		spyOn(performance, 'now').mockImplementation(() => now);
		const builds = new RunningBuilds();
		expect(builds.mayEnd()).toBe(false);
		builds.start();
		now += ENDLESS_BUILD_MS - 1;
		expect([builds.compiling(), builds.mayEnd()]).toEqual([0, true]);
		now += 1;
		expect(builds.mayEnd()).toBe(false);
	});
});
