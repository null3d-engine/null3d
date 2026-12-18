import { afterEach, describe, expect, test } from 'bun:test';
import { onEngineStop, startHelperWorkers, stopHelperWorkers } from './helper-workers';

/** Lets every promise reaction that is ready run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// Every test ends with an engine that runs, so a stop does not reach the next test, or the next file
// of the process: the stopped flag belongs to the thread.
afterEach(() => startHelperWorkers());

describe('helper workers', () => {
	test('a stop ends the helpers that it registered', () => {
		const stopped: string[] = [];
		onEngineStop(() => stopped.push('first'));
		stopHelperWorkers();
		expect(stopped).toEqual(['first']);
	});

	test('a helper that a stop missed, because its loader started later, stops at once', async () => {
		const stopped: string[] = [];
		stopHelperWorkers();
		// The loader's code arrived after the stop: its helper must not wait for the next engine's
		// stop, or the next engine would reuse it with no page worker behind it.
		onEngineStop(() => stopped.push('late'));
		expect(stopped).toEqual([]);
		await settle();
		expect(stopped).toEqual(['late']);
	});

	test('a late helper that forgets its stop before it runs does not stop', async () => {
		const stopped: string[] = [];
		stopHelperWorkers();
		const forget = onEngineStop(() => stopped.push('late'));
		forget();
		await settle();
		expect(stopped).toEqual([]);
	});

	test('the next engine starts its helpers afresh', () => {
		const stopped: string[] = [];
		stopHelperWorkers();
		startHelperWorkers();
		onEngineStop(() => stopped.push('next'));
		stopHelperWorkers();
		expect(stopped).toEqual(['next']);
	});

	test('a helper that forgets its stop does not hear the next one', () => {
		const stopped: string[] = [];
		const forget = onEngineStop(() => stopped.push('gone'));
		forget();
		stopHelperWorkers();
		expect(stopped).toEqual([]);
	});
});

// A production sketch thread holds two copies of these modules: the engine's worker code, and the
// sketch's own bundle. A query string gives a test a second copy, as such a build has.
describe('two copies of the helper registry in one thread', () => {
	const copyOf = <T>(file: string): Promise<T> => import(`./${file}.ts?second-copy`);

	test('a late helper of the second copy stops at once after the first copy stopped', async () => {
		const second = await copyOf<typeof import('./helper-workers')>('helper-workers');
		let stopped = false;
		stopHelperWorkers();
		// The second copy's loader starts after the stop: every copy must see the stop.
		second.onEngineStop(() => {
			stopped = true;
		});
		expect(stopped).toBe(false);
		await settle();
		expect(stopped).toBe(true);
	});
});
