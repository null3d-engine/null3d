// The clock, timer and microtask host service, web side. Each call reaches the browser's own method
// at call time so tests and polyfills that replace a clock or timer are seen.

export function now(): number {
	return globalThis.performance.now();
}

export function timeOrigin(): number {
	return globalThis.performance?.timeOrigin ?? 0;
}

export function setTimeout(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	return globalThis.setTimeout(callback, timeout, ...args) as unknown as number;
}

export function clearTimeout(id?: number): void {
	globalThis.clearTimeout(id);
}

export function setInterval(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	return globalThis.setInterval(callback, timeout, ...args) as unknown as number;
}

export function clearInterval(id?: number): void {
	globalThis.clearInterval(id);
}

export function queueMicrotask(callback: () => void): void {
	globalThis.queueMicrotask(callback);
}

interface FrameGlobals {
	requestAnimationFrame?: (callback: (time: number) => void) => number;
	cancelAnimationFrame?: (id: number) => void;
}

/** True when this context offers animation frame callbacks. */
export function frameClockAvailable(): boolean {
	return typeof (globalThis as FrameGlobals).requestAnimationFrame === 'function';
}

/** Runs `callback` before the next animation frame. */
export function requestFrame(callback: (time: number) => void): number {
	return (globalThis as FrameGlobals).requestAnimationFrame!(callback);
}

/** Stops an animation frame callback from `requestFrame`. */
export function cancelFrame(id: number): void {
	(globalThis as FrameGlobals).cancelAnimationFrame?.(id);
}
