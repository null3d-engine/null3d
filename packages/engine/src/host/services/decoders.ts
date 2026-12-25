// Native decoder support, web side. The browser decoders use WebAssembly, so the task loader
// compiles their modules as usual.

export const nativeDecoderModule: ((url: URL) => WebAssembly.Module | undefined) | undefined =
	undefined;
