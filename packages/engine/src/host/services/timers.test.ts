import { afterEach, describe, expect, test } from 'bun:test';
import {
	cancelFrame as nativeCancelFrame,
	frameClockAvailable as nativeFrameClockAvailable,
	now as nativeNow,
	requestFrame as nativeRequestFrame,
	timeOrigin as nativeTimeOrigin,
} from './timers.native.ts';
import {
	cancelFrame as webCancelFrame,
	frameClockAvailable as webFrameClockAvailable,
	now as webNow,
	requestFrame as webRequestFrame,
	timeOrigin as webTimeOrigin,
} from './timers.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PREVIOUS_RAF = Object.getOwnPropertyDescriptor(GLOBALS, 'requestAnimationFrame');
const PREVIOUS_CANCEL_RAF = Object.getOwnPropertyDescriptor(GLOBALS, 'cancelAnimationFrame');

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
	for (const [name, previous] of [
		['requestAnimationFrame', PREVIOUS_RAF],
		['cancelAnimationFrame', PREVIOUS_CANCEL_RAF],
	] as const) {
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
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

	test('schedules and cancels animation frames on the web side', () => {
		let requested: ((time: number) => void) | undefined;
		const cancelled: number[] = [];
		GLOBALS.requestAnimationFrame = (callback: (time: number) => void) => {
			requested = callback;
			return 7;
		};
		GLOBALS.cancelAnimationFrame = (id: number) => cancelled.push(id);
		expect(webFrameClockAvailable()).toBe(true);
		const times: number[] = [];
		expect(
			webRequestFrame((time) => {
				times.push(time);
			}),
		).toBe(7);
		requested?.(12);
		expect(times).toEqual([12]);
		webCancelFrame(7);
		expect(cancelled).toEqual([7]);
		GLOBALS.requestAnimationFrame = undefined;
		expect(webFrameClockAvailable()).toBe(false);
	});

	test('forwards animation frames to the native host hooks', () => {
		const cancelled: number[] = [];
		let requested: ((time: number) => void) | undefined;
		GLOBALS.__null3dHost = {
			requestFrame(callback: (time: number) => void) {
				requested = callback;
				return 11;
			},
			cancelFrame(id: number) {
				cancelled.push(id);
			},
		};
		expect(nativeFrameClockAvailable()).toBe(true);
		const times: number[] = [];
		expect(
			nativeRequestFrame((time) => {
				times.push(time);
			}),
		).toBe(11);
		requested?.(3);
		expect(times).toEqual([3]);
		nativeCancelFrame(11);
		expect(cancelled).toEqual([11]);
		GLOBALS.__null3dHost = {};
		expect(nativeFrameClockAvailable()).toBe(false);
	});
});
