// WebAssembly modules in worker requests, native side. The native host cannot structure-clone a
// compiled WebAssembly.Module, so the source bytes travel in its place and the worker compiles
// them. A native decoder placeholder is already bytes, and its wrapper ignores it.

import type { TaskWasmModule } from '../../workers/tasks';

/** The key under which the native page bootstrap records the bytes of a compiled module. */
const MODULE_SOURCE = Symbol.for('null3d.wasmModuleSource');

/** A compiled module as a worker request carries it, using its bytes where the page recorded them. */
export function moduleForWorker(module: WebAssembly.Module): TaskWasmModule {
	const lookup = (globalThis as Record<PropertyKey, unknown>)[MODULE_SOURCE];
	if (typeof lookup === 'function' && typeof module === 'object' && module !== null) {
		const bytes = (lookup as (value: object) => ArrayBuffer | undefined)(module);
		if (bytes !== undefined) return bytes;
	}
	return module;
}

/** A worker request's module or bytes as a module that the worker's task code can use. */
export async function resolveWorkerModule(
	module: WebAssembly.Module | ArrayBuffer,
): Promise<WebAssembly.Module> {
	return module instanceof ArrayBuffer && module.byteLength > 0
		? WebAssembly.compile(module)
		: (module as WebAssembly.Module);
}
