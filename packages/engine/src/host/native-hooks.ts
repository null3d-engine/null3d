// The native host's hook object, read from the global where the JavaScriptCore host installs it.
// The web side has no such global, so its absence chooses the browser implementation.

import type { NativeHostHooks } from './types.ts';

/** The hooks that the native host installed, or undefined on a web context. */
export function nativeHostHooks(): NativeHostHooks | undefined {
	const hooks = (globalThis as { __null3dHost?: unknown }).__null3dHost;
	return hooks !== null && typeof hooks === 'object' ? (hooks as NativeHostHooks) : undefined;
}

/** True when this JavaScript context runs inside the native host. */
export function isNativeHost(): boolean {
	return nativeHostHooks() !== undefined;
}

/** The memory object that the native host installed on this context, when it exists. */
export function nativeHostMemory(): WebAssembly.Memory | undefined {
	const memory = (globalThis as { memory?: unknown }).memory;
	if (memory === null || typeof memory !== 'object') return undefined;
	const buffer = (memory as { buffer?: unknown }).buffer;
	if (buffer === null || typeof buffer !== 'object') return undefined;
	return memory as WebAssembly.Memory;
}
