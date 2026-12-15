// WebAssembly modules in worker requests, web side. Browser structured clone carries a compiled
// module itself, so these calls keep the module as it is.

/** A compiled module as a worker request carries it. */
export const moduleForWorker = (module: WebAssembly.Module): WebAssembly.Module => module;

/** A worker request's compiled module or bytes as a compiled module. */
export const resolveWorkerModule = (module: WebAssembly.Module | ArrayBuffer): WebAssembly.Module =>
	module as WebAssembly.Module;
