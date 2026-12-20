// How the engine's core reaches this context, native side: the host links the core into the app,
// and installs its binding and its memory as globals before any engine code runs.

import { EngineError } from '../../errors/engine-error';
import type { Build } from '../../shared/core';
import { nativeHostMemory } from '../native-hooks.ts';

/** E1402 for a part of the core that the host has not installed. */
function missing(build: Build, part: string): EngineError {
	return new EngineError(
		'E1402',
		`the native host has not installed the ${build} engine core ${part} in this context.`,
	);
}

/** The core binding that the host installed. The host needs no address for it. */
export async function importCoreGlue(build: Build, _address: URL): Promise<unknown> {
	const glue = (globalThis as { glue?: unknown }).glue;
	if (glue === null || typeof glue !== 'object') throw missing(build, 'binding');
	return glue;
}

/** The memory of the core that the host runs. */
export function installedCoreMemory(build: Build): WebAssembly.Memory {
	const memory = nativeHostMemory();
	if (memory === undefined) throw missing(build, 'memory');
	return memory;
}
