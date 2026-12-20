// How the engine's core reaches this context, browser side: the page downloads the generated module
// and the WebAssembly file, and the core gets its memory when it starts.

import type { Build } from '../../shared/core';

/** Imports the generated module that binds the core of `build`, from its address. */
export function importCoreGlue(_build: Build, address: URL): Promise<unknown> {
	return import(/* @vite-ignore */ address.href);
}

/** The memory of a core that the host itself runs. No browser does, so there is none. */
export function installedCoreMemory(_build: Build): WebAssembly.Memory | undefined {
	return undefined;
}
