import { afterEach, describe, expect, test } from 'bun:test';
import { onEngineStop, startHelperWorkers, stopHelperWorkers } from './helper-workers';

/** Lets every promise reaction that is ready run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('helper workers', () => {
	// Every test ends with an engine that runs, so a helper that one test stops does not reach the next.
	afterEach(() => startHelperWorkers());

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
