// The native host's hook object, read from the global where the JavaScriptCore host installs it.
// The web side has no such global, so its absence chooses the browser implementation.

import type { NativeHostHooks } from './types.ts';

/** The base address that native builds serve app assets from when the host gives none. */
export const NATIVE_ASSET_BASE = 'https://appassets.androidplatform.net/';

/** The hooks that the native host installed, or undefined on a web context. */
export function nativeHostHooks(): NativeHostHooks | undefined {
	const hooks = (globalThis as { __null3dHost?: unknown }).__null3dHost;
	return hooks !== null && typeof hooks === 'object' ? (hooks as NativeHostHooks) : undefined;
}

/** True when this JavaScript context runs inside the native host. */
export function isNativeHost(): boolean {
	return Boolean(nativeHostHooks());
}

/** The native host hooks, as an error when the context is not the native host. */
export function requireNativeHostHooks(): NativeHostHooks {
	const hooks = nativeHostHooks();
	if (hooks === undefined) throw new Error('null3D: the native host hooks are not available.');
	return hooks;
}

/** The memory object that the native host installed on this context, when it exists. */
export function nativeHostMemory(): WebAssembly.Memory | undefined {
	const memory = (globalThis as { memory?: unknown }).memory;
	const buffer =
		memory !== null && typeof memory === 'object'
			? (memory as { buffer?: unknown }).buffer
			: undefined;
	return buffer && typeof buffer === 'object' ? (memory as WebAssembly.Memory) : undefined;
}
