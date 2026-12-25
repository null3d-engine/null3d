// The WebAssembly host service, native side. JavaScriptCore provides WebAssembly, and the native
// page bootstrap adapts streaming compilation and instantiation to the host response shape.

/** WebAssembly bytes as the service accepts them. */
export type WasmBytes = ArrayBuffer | ArrayBufferView;

/** The import objects a WebAssembly instance takes. */
export type WasmImports = Record<string, Record<string, unknown>>;

/** True when the engine accepts `bytes` as a WebAssembly module. */
export function validate(bytes: WasmBytes): boolean {
	return WebAssembly.validate(bytes as never);
}

/** Compiles WebAssembly bytes to a module. */
export function compile(bytes: WasmBytes): Promise<WebAssembly.Module> {
	return WebAssembly.compile(bytes as never);
}

/** Compiles a WebAssembly response while it downloads. */
export function compileStreaming(source: unknown): Promise<WebAssembly.Module> {
	return WebAssembly.compileStreaming(source as Response);
}

/** Compiles a module and returns a promised instance of it. */
export function instantiate(
	module: WebAssembly.Module,
	imports?: WasmImports,
): Promise<WebAssembly.Instance> {
	return WebAssembly.instantiate(module, imports as never);
}

/** Compiles WebAssembly bytes to a module synchronously. */
export function createModule(bytes: WasmBytes): WebAssembly.Module {
	return new WebAssembly.Module(bytes as never);
}

/** Makes an instance of a compiled module synchronously. */
export function createInstance(
	module: WebAssembly.Module,
	imports?: WasmImports,
): WebAssembly.Instance {
	return new WebAssembly.Instance(module, imports as never);
}

/** Makes WebAssembly memory from `descriptor`. */
export function createMemory(descriptor: WebAssembly.MemoryDescriptor): WebAssembly.Memory {
	return new WebAssembly.Memory(descriptor);
}

/** True when `error` is WebAssembly's compile error. */
export function isCompileError(error: unknown): boolean {
	return error instanceof WebAssembly.CompileError;
}
