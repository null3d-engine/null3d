import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { logDebug, logError, logInfo, logWarn } from './log.ts';

const spies = [
	spyOn(console, 'warn').mockImplementation(() => {}),
	spyOn(console, 'error').mockImplementation(() => {}),
	spyOn(console, 'info').mockImplementation(() => {}),
	spyOn(console, 'debug').mockImplementation(() => {}),
];

afterEach(() => {
	for (const spy of spies) spy.mockClear();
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
});
