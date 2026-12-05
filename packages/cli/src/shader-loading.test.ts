// The live loading state that the record and verify commands read: a page's residency groups,
// their loads, and its pipeline builds. A page settles when every named group is resident, no load
// runs, and no pipeline has built for the settle period. A group that never arrives fails the run
// with E1231, naming it.
import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import {
	heldWarning,
	missedError,
	missedGroups,
	readLoading,
	recordingPath,
	waitForLoads,
} from './shader-loading.js';

/** A page whose canvas holds `state`, or none. */
function fakePage(get: () => unknown): Page {
	return {
		evaluate: async () => (get() === null ? null : JSON.stringify(get())),
	} as unknown as Page;
}

/** An idle state with `groups` named and the same ones resident. */
function idle(groups: string[] = ['first-view'], builds = 3) {
	return { loading: false, groups, resident: [...groups], running: [], builds, building: false };
}

describe('readLoading', () => {
	it('reads the state that the canvas holds, and nothing without one', async () => {
		expect(await readLoading(fakePage(() => idle()))).toMatchObject({ loading: false });
		expect(await readLoading(fakePage(() => null))).toBeNull();
	});
});

describe('waitForLoads', () => {
	it('returns once the page is idle for the settle period', async () => {
		const started = performance.now();
		const result = await waitForLoads(
			fakePage(() => idle()),
			{ maxMs: 2000, settleMs: 100 },
		);
		expect(result.available).toBe(true);
		expect(performance.now() - started).toBeGreaterThanOrEqual(90);
	});

	it('waits while a group loads, and returns once it is resident', async () => {
		let state = {
			loading: true,
			groups: ['first-view', 'later'],
			resident: ['first-view'],
			running: ['later'],
			builds: 4,
			building: false,
		};
		setTimeout(() => {
			state = idle(['first-view', 'later'], 5);
		}, 100);
		const result = await waitForLoads(
			fakePage(() => state),
			{ maxMs: 3000, settleMs: 50 },
		);
		expect(result.available).toBe(true);
		expect(result.state?.resident).toEqual(['first-view', 'later']);
	});

	it('fails with E1231, naming the group that never became resident', async () => {
		const state = {
			loading: true,
			groups: ['first-view', 'later'],
			resident: ['first-view'],
			running: [],
			builds: 4,
			building: false,
		};
		const failure = waitForLoads(
			fakePage(() => state),
			{ maxMs: 150, settleMs: 50 },
		);
		await expect(failure).rejects.toThrow(/E1231/);
		await expect(failure).rejects.toThrow(/"later"/);
	});

	it('returns at once for a page that writes no state', async () => {
		const result = await waitForLoads(
			fakePage(() => null),
			{ maxMs: 1000, settleMs: 500 },
		);
		expect(result).toEqual({ available: false });
	});

	it('keeps waiting while a pipeline builds, after every group is resident', async () => {
		const started = performance.now();
		let state: unknown = { ...idle(['first-view'], 1), loading: true, building: true };
		setTimeout(() => {
			state = idle(['first-view'], 2);
		}, 200);
		const result = await waitForLoads(
			fakePage(() => state),
			{ maxMs: 3000, settleMs: 100 },
		);
		expect(result.available).toBe(true);
		expect(performance.now() - started).toBeGreaterThanOrEqual(280);
	});
});

describe('missedError', () => {
	it('names the groups that stayed not resident', () => {
		const state = {
			loading: true,
			groups: ['first-view', 'later', 'detail'],
			resident: ['first-view'],
			running: [],
			builds: 0,
			building: false,
		};
		expect(missedGroups(state)).toEqual(['later', 'detail']);
		const line = missedError(state, 60_000);
		expect(line).toContain('E1231');
		expect(line).toContain('"later"');
		expect(line).toContain('"detail"');
		expect(line).toContain('60 s');
	});

	it('names a load that still runs when every group is resident', () => {
		const state = {
			loading: true,
			groups: ['first-view'],
			resident: ['first-view'],
			running: ['first-view'],
			builds: 0,
			building: false,
		};
		expect(missedError(state, 5_000)).toContain('still ran');
	});
});

describe('recordingPath', () => {
	it("removes the hold, GPU and preset switches and keeps the page's own", () => {
		expect(recordingPath('/?hold=&gpu=webgl2&preset=low&mode=night')).toBe('/?mode=night');
		expect(recordingPath('/venue')).toBe('/venue');
		expect(recordingPath('/venue?preset=high')).toBe('/venue');
	});
});

describe('heldWarning', () => {
	it('names the groups that a held page did not make resident', () => {
		const state = {
			loading: true,
			groups: ['first-view', 'detail'],
			resident: [],
			running: ['detail'],
			builds: 2,
			building: false,
		};
		const lines = heldWarning('/venue', state);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('"detail"');
		expect(lines[0]).not.toContain('"first-view"');
		expect(lines[0]).toContain('--live /venue');
	});

	it('prints the page without the switches that made it hold', () => {
		const state = {
			loading: true,
			groups: ['first-view', 'detail'],
			resident: [],
			running: ['detail'],
			builds: 2,
			building: false,
		};
		// The recorder's path carries the hold, GPU and preset switches that it chose.
		const lines = heldWarning('/?hold=&gpu=webgl2&preset=low&mode=night', state);
		expect(lines[0]).toContain('--live /?mode=night');
		expect(lines[0]).not.toContain('hold=');
		expect(lines[0]).not.toContain('gpu=');
		expect(lines[0]).not.toContain('preset=');
	});

	it('says nothing when every named group is resident, or the page writes no state', () => {
		expect(heldWarning('/venue', idle())).toEqual([]);
		expect(heldWarning('/venue', null)).toEqual([]);
	});
});
