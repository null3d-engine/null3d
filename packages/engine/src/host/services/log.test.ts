import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { setLogSink } from '../log-sink.ts';
import { logDebug, logError, logInfo, logWarn } from './log.ts';

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
	spies = [
		spyOn(console, 'warn').mockImplementation(() => {}),
		spyOn(console, 'error').mockImplementation(() => {}),
		spyOn(console, 'info').mockImplementation(() => {}),
		spyOn(console, 'debug').mockImplementation(() => {}),
	];
});

afterEach(() => {
	for (const spy of spies) spy.mockRestore();
	spies = [];
});

describe('log host service helpers', () => {
	test('forwards each level with its values', () => {
		logWarn('a', 1);
		logError('b', 2);
		logInfo('c', 3);
		logDebug('d', 4);
		expect(spies[0]).toHaveBeenCalledWith('a', 1);
		expect(spies[1]).toHaveBeenCalledWith('b', 2);
		expect(spies[2]).toHaveBeenCalledWith('c', 3);
		expect(spies[3]).toHaveBeenCalledWith('d', 4);
	});

	test('gives calls to a sink instead of the console while one is set', () => {
		const logs: [string, readonly unknown[]][] = [];
		const previous = setLogSink((level, args) => logs.push([level, args]));
		try {
			logWarn('captured', 1);
		} finally {
			setLogSink(previous);
		}
		expect(logs).toEqual([['warn', ['captured', 1]]]);
		expect(spies[0]).not.toHaveBeenCalled();
	});
});
