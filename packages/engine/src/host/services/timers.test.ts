import { afterEach, describe, expect, test } from 'bun:test';
import { now as nativeNow, timeOrigin as nativeTimeOrigin } from './timers.native.ts';
import { now as webNow, timeOrigin as webTimeOrigin } from './timers.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

describe('timer and clock host service', () => {
	test('reads the browser clock and its origin on the web side', () => {
		expect(webNow()).toBeGreaterThanOrEqual(0);
		expect(webTimeOrigin()).toBe(globalThis.performance.timeOrigin);
	});

	test('reads the native clock and derives an epoch origin from its monotonic clock', () => {
		GLOBALS.__null3dHost = { now: () => 250 };
		const before = Date.now();
		expect(nativeNow()).toBe(250);
		const origin = nativeTimeOrigin();
		const after = Date.now();
		expect(origin).toBeGreaterThanOrEqual(before - 250);
		expect(origin).toBeLessThanOrEqual(after - 250);
		expect(nativeTimeOrigin()).toBe(origin);
	});
});
