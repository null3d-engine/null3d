// The timer and microtask host service, web side. Each call reaches the browser's own method at
// call time so tests and polyfills that replace a timer are seen.

export function setTimeout(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	return globalThis.setTimeout(callback, timeout, ...args) as unknown as number;
}

export function clearTimeout(id?: number): void {
	if (id !== undefined) globalThis.clearTimeout(id);
}

export function setInterval(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	return globalThis.setInterval(callback, timeout, ...args) as unknown as number;
}

export function clearInterval(id?: number): void {
	if (id !== undefined) globalThis.clearInterval(id);
}

export function queueMicrotask(callback: () => void): void {
	globalThis.queueMicrotask(callback);
}
