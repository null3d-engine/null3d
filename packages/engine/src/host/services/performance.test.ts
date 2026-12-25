import { afterEach, describe, expect, test } from 'bun:test';
import {
	heapMemoryBytes as nativeHeapMemoryBytes,
	memoryMeasure as nativeMemoryMeasure,
	observePerformance as nativeObservePerformance,
	performanceMark as nativePerformanceMark,
	performanceObserverSupported as nativePerformanceObserverSupported,
	resourceEntries as nativeResourceEntries,
} from './performance.native.ts';
import {
	heapMemoryBytes,
	memoryMeasure,
	observePerformance,
	performanceMark,
	performanceObserverSupported,
	resourceEntries,
} from './performance.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const SAVED: { object: object; key: string; descriptor: PropertyDescriptor | undefined }[] = [];

function stub(object: object, key: string, value: unknown): void {
	SAVED.push({ object, key, descriptor: Object.getOwnPropertyDescriptor(object, key) });
	Object.defineProperty(object, key, { value, writable: true, configurable: true });
}

afterEach(() => {
	for (const { object, key, descriptor } of SAVED.splice(0).reverse()) {
		if (descriptor === undefined) Reflect.deleteProperty(object, key);
		else Object.defineProperty(object, key, descriptor);
	}
});

describe('the performance host service', () => {
	test('reads memories, marks, resource entries and observers on the web side', async () => {
		const measurement = { bytes: 42, breakdown: [{ bytes: 42, attribution: [] }] };
		let calls = 0;
		stub(performance, 'measureUserAgentSpecificMemory', function (this: unknown) {
			expect(this).toBe(performance);
			calls++;
			return Promise.resolve(measurement);
		});
		stub(performance, 'memory', { usedJSHeapSize: 123 });
		stub(performance, 'getEntriesByType', (type: string) =>
			type === 'resource' ? [{ name: 'a.wasm', encodedBodySize: 9 }] : [],
		);
		const marks: unknown[] = [];
		stub(performance, 'mark', (name: string, options: unknown) => marks.push([name, options]));
		const measure = memoryMeasure();
		expect(measure).toBeDefined();
		expect(await measure?.()).toBe(measurement);
		expect(calls).toBe(1);
		expect(heapMemoryBytes()).toBe(123);
		expect(resourceEntries()).toEqual([{ name: 'a.wasm', encodedBodySize: 9 }]);
		performanceMark('null3d-test', 5);
		expect(marks).toEqual([['null3d-test', { startTime: 5 }]]);

		let received: unknown;
		let disconnected = false;
		class FakeObserver {
			static supportedEntryTypes = ['longtask', 'event'];
			private readonly callback: (list: { getEntries(): unknown[] }) => void;
			constructor(callback: (list: { getEntries(): unknown[] }) => void) {
				this.callback = callback;
			}
			observe(options: unknown): void {
				expect(options).toEqual({ type: 'event', durationThreshold: 16 });
				this.callback({ getEntries: () => [{ startTime: 1, duration: 2, processingStart: 1.5 }] });
			}
			disconnect(): void {
				disconnected = true;
			}
		}
		stub(globalThis, 'PerformanceObserver', FakeObserver);
		expect(performanceObserverSupported(['longtask'])).toBe(true);
		expect(performanceObserverSupported(['missing'])).toBe(false);
		const stop = observePerformance(
			'event',
			(entries) => {
				received = entries;
			},
			16,
		);
		expect(received).toEqual([{ startTime: 1, duration: 2, processingStart: 1.5 }]);
		stop();
		expect(disconnected).toBe(true);
	});

	test('reports the native performance helpers as unavailable', async () => {
		expect(nativeMemoryMeasure()).toBeUndefined();
		expect(nativeHeapMemoryBytes()).toBeUndefined();
		expect(nativeResourceEntries()).toEqual([]);
		expect(() => nativePerformanceMark()).not.toThrow();
		expect(nativePerformanceObserverSupported()).toBe(false);
		expect(() => nativeObservePerformance()()).not.toThrow();
	});
});
