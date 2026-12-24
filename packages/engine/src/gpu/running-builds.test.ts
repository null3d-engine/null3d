import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { RunningBuilds, STUCK_BUILD_MS } from './running-builds';

describe('RunningBuilds', () => {
	afterEach(() => {
		(performance.now as unknown as { mockRestore?: () => void }).mockRestore?.();
	});

	it('counts each build that runs until a stuck build time has gone by since its start', () => {
		let now = 1000;
		spyOn(performance, 'now').mockImplementation(() => now);
		const builds = new RunningBuilds();
		const first = builds.start();
		now += 1500;
		const second = builds.start();
		expect([builds.size, builds.young()]).toEqual([2, 2]);
		// The first has compiled for longer than a stuck build, so it no longer counts.
		now += STUCK_BUILD_MS - 1000;
		expect([builds.size, builds.young()]).toEqual([2, 1]);
		builds.end(second);
		expect([builds.size, builds.young()]).toEqual([1, 0]);
		builds.end(first);
		expect(builds.size).toBe(0);
	});
});
