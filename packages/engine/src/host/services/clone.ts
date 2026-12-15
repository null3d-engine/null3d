// The clone host service, web side. Structured copies reach the browser's structuredClone at call
// time, so a test or polyfill that replaces it is seen.

interface CloneGlobals {
	readonly structuredClone?: (
		value: unknown,
		options?: { readonly transfer?: ArrayBuffer[] },
	) => unknown;
}

/**
 * Copies `value` as structuredClone does, moving the buffers in `options.transfer`. The transfer
 * list holds ArrayBuffer values only, because the native clone helper moves only those.
 */
export function clone<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T {
	const cloneFunction = (globalThis as unknown as CloneGlobals).structuredClone;
	if (typeof cloneFunction !== 'function')
		throw new Error('null3D: this context has no structuredClone.');
	return (options === undefined ? cloneFunction(value) : cloneFunction(value, options)) as T;
}
