// When a scene asks for more job workers, from the parallel work that its frames hand out.
import { describe, expect, it } from 'bun:test';
import type { CoreGlue } from '../shared/core';
import { JOB_TIMED_WORK, JobGrowth } from './job-growth';

/** A growth over a core whose frames hand out `us` microseconds of work, with its timing calls. */
function growth(us: number, most = 8) {
	const timed: boolean[] = [];
	const scene = { us };
	const glue = {
		takeHandedWork: () => JOB_TIMED_WORK,
		takeHandedUs: () => scene.us,
		timeHandedLoops: (on: boolean) => timed.push(on),
	} as unknown as CoreGlue;
	const jobs = new JobGrowth(glue, most);
	/** Steps frames 16 ms apart from `from` until one asks, and gives its number, or 0. */
	const asksAfter = (from: number, frames: number, asked = 0) => {
		for (let k = 1; k <= frames; k++) if (jobs.step({ ms: from + k * 16 }, asked) > 0) return k;
		return 0;
	};
	return { jobs, scene, timed, asksAfter };
}

describe('the growth of the job workers', () => {
	it('asks for twice the job workers, and at least 2, after a window with enough work', () => {
		const { jobs, asksAfter } = growth(1000);
		// The first frame starts the timing, and the window takes the 30 frames after it.
		expect(asksAfter(0, 100)).toBe(31);
		for (let k = 1; k < 30; k++) expect(jobs.step({ ms: 1000 + k * 16 }, 3)).toBe(0);
		expect(jobs.step({ ms: 1500 }, 3)).toBe(6);
	});

	it('stops the timing for good once every job worker was asked for', () => {
		const { jobs, timed } = growth(1000, 2);
		jobs.step({ ms: 16 }, 0);
		expect(jobs.step({ ms: 32 }, 2)).toBe(0);
		jobs.step({ ms: 48 }, 2);
		expect(timed).toEqual([true, false]);
	});

	it("drops the old scene's pause as a new scene begins", () => {
		const { jobs, scene, asksAfter } = growth(0);
		// A long scene with little work pauses the check late in its own time.
		expect(asksAfter(60_000, 40)).toBe(0);
		scene.us = 1000;
		jobs.beginScene();
		expect(asksAfter(0, 100)).toBe(31);
	});
});
