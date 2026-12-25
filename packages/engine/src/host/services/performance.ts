// The performance host service, web side. Marks, resource timing, heap measurements and observers
// reach the browser's performance API at call time.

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

interface PerformanceGlobals {
	readonly performance?: {
		readonly measureUserAgentSpecificMemory?: () => Promise<HostMemoryMeasurement>;
		readonly memory?: { readonly usedJSHeapSize?: number };
		getEntriesByType?: (type: string) => readonly unknown[];
		mark?: (name: string, options?: { readonly startTime?: number }) => unknown;
	};
	readonly PerformanceObserver?: {
		readonly supportedEntryTypes?: readonly string[];
		new (
			callback: (list: { getEntries(): unknown[] }) => void,
		): {
			observe(options: unknown): void;
			disconnect(): void;
		};
	};
}

function globals(): PerformanceGlobals {
	return globalThis as unknown as PerformanceGlobals;
}

/** The browser's whole-page memory measurement, or undefined when it offers none. */
export function memoryMeasure(): HostMemoryMeasure | undefined {
	const perf = globals().performance;
	const measure = perf?.measureUserAgentSpecificMemory;
	return typeof measure === 'function' ? () => measure.call(perf) : undefined;
}

/** The page thread's JavaScript heap in bytes, or undefined when the browser does not report it. */
export function heapMemoryBytes(): number | undefined {
	const memory = globals().performance?.memory;
	return typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize : undefined;
}

/** The browser's resource timing entries. */
export function resourceEntries(): readonly HostResourceTimingLike[] {
	const entries = globals().performance?.getEntriesByType;
	return typeof entries === 'function'
		? (entries.call(globals().performance, 'resource') as readonly HostResourceTimingLike[])
		: [];
}

/** The browser's navigation timing entries; the first names how the page loaded, such as `reload`. */
export function navigationEntries(): readonly HostNavigationTimingLike[] {
	const entries = globals().performance?.getEntriesByType;
	return typeof entries === 'function'
		? (entries.call(globals().performance, 'navigation') as readonly HostNavigationTimingLike[])
		: [];
}

/** Writes a user timing mark; browsers without marks leave the timeline unchanged. */
export function performanceMark(name: string, startTime?: number): void {
	const perf = globals().performance;
	if (typeof perf?.mark !== 'function') return;
	try {
		perf.mark(name, startTime === undefined ? undefined : { startTime });
	} catch {
		// A browser without user timing marks still has its own attributes and figures.
	}
}

/** True when the browser's performance observer can observe all `types`. */
export function performanceObserverSupported(types: readonly string[]): boolean {
	const supported = globals().PerformanceObserver?.supportedEntryTypes ?? [];
	return types.every((type) => supported.includes(type));
}

/**
 * Observes performance timeline entries of `type`, calling `callback` for each delivery, and
 * returns a function that stops observing. Does nothing where the observer is unavailable.
 */
export function observePerformance(
	type: string,
	callback: (entries: readonly HostPerformanceEntryLike[]) => void,
	durationThreshold?: number,
): () => void {
	const Observer = globals().PerformanceObserver;
	if (typeof Observer !== 'function') return () => {};
	const observer = new Observer((list) => {
		callback(list.getEntries() as HostPerformanceEntryLike[]);
	});
	observer.observe(
		durationThreshold === undefined
			? { type }
			: {
					type,
					durationThreshold,
				},
	);
	return () => observer.disconnect();
}
