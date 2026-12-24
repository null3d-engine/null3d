// The addresses of the engine core. Each keeps the literal form that bundlers read, so the builds
// ship the core beside the engine's code. Every start file that loads the core carries this module
// whole, so an address of anything else belongs in a module of its own, which loads with its user.

/** The engine core's glue and WebAssembly file for each build. */
export const coreFiles = {
	threaded: {
		glue: new URL('../../../dist/wasm/threaded/null3d.js', import.meta.url),
		wasm: {
			webgpu: new URL('../../../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url),
			webgl2: new URL('../../../dist/wasm/threaded/null3d_bg-webgl2.wasm', import.meta.url),
		},
	},
	single: {
		glue: new URL('../../../dist/wasm/single/null3d.js', import.meta.url),
		wasm: {
			webgpu: new URL('../../../dist/wasm/single/null3d_bg-webgpu.wasm', import.meta.url),
			webgl2: new URL('../../../dist/wasm/single/null3d_bg-webgl2.wasm', import.meta.url),
		},
	},
} as const;
