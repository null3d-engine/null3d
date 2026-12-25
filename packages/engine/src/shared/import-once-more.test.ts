import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { importOnceMore } from './import-once-more';

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
	warn = spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

/** A module load that fails its first `failures` times, and the count of its calls. */
function flaky(failures: number) {
	const calls = { count: 0 };
	const load = async () => {
		calls.count++;
		if (calls.count <= failures)
			throw new TypeError(`Importing a module script failed ${calls.count}`);
		return { shaders: 'module' };
	};
	return { calls, load };
}

test('imports a module once more after a short wait when its download failed, and notes it', async () => {
	const { calls, load } = flaky(1);
	expect(await importOnceMore(load, 'the shaders of bloom', 0)).toEqual({ shaders: 'module' });
	expect(calls.count).toBe(2);
	expect(warn).toHaveBeenCalledWith(
		'null3D: the shaders of bloom did not load (Importing a module script failed 1), so the engine imports it once more',
	);
});

test('imports a module that loads at once one time, and fails with the first reason when both imports fail', async () => {
	const once = flaky(0);
	await importOnceMore(once.load, 'the shaders of bloom', 0);
	expect([once.calls.count, warn.mock.calls.length]).toEqual([1, 0]);
	const never = flaky(2);
	await expect(importOnceMore(never.load, 'the shaders of bloom', 0)).rejects.toThrow(
		'Importing a module script failed 1',
	);
	expect(never.calls.count).toBe(2);
});
