// The performance host service, native side. Timeline marks, observers and browser heap
// measurements have no native implementation yet; the clock itself lives in the timers service.

/** The memory measurement that a browser reports for the whole page. */
export interface HostMemoryMeasurement {
	readonly bytes: number;
	breakdown: {
		bytes: number;
		attribution: { url?: string; scope?: string }[];
		types?: string[];
	}[];
}

/** Makes the browser's whole-page memory measurement. */
export type HostMemoryMeasure = () => Promise<HostMemoryMeasurement>;

/** A performance timeline entry that the engine reads from an observer. */
export interface HostPerformanceEntryLike {
	readonly startTime: number;
	readonly duration: number;
	readonly processingStart?: number;
}

/** A resource timing entry that the engine reads. */
export interface HostResourceTimingLike {
	readonly name: string;
	readonly encodedBodySize: number;
}

/** A navigation timing entry that the engine reads. */
export interface HostNavigationTimingLike {
	readonly type?: string;
}

/** True when the native host offers whole-page memory measurement. */
export function memoryMeasure(): HostMemoryMeasure | undefined {
	return undefined;
}

/** The page thread's JavaScript heap in bytes; the native host reports none. */
export function heapMemoryBytes(): number | undefined {
	return undefined;
}

/** The native host's resource timing entries; it reports none. */
export function resourceEntries(): readonly HostResourceTimingLike[] {
	return [];
}

/** The native host's navigation timing entries; it reports none. */
export function navigationEntries(): readonly HostNavigationTimingLike[] {
	return [];
}

/** Writes a user timing mark; the native host has no timeline marks yet. */
export function performanceMark(): void {}

/** True when the native host can observe performance timeline entries. */
export function performanceObserverSupported(): boolean {
	return false;
}

/** Observes performance timeline entries; the native host has none to observe. */
export function observePerformance(): () => void {
	return () => {};
}
