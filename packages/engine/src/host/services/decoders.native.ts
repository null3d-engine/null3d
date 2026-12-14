// Native decoder support, native side. The native host supplies the decoders as hooks, so a
// decoder WebAssembly file needs no compile and its wrappers call the hooks directly.

import { nativeHostHooks, requireNativeHostHooks } from '../native-hooks.ts';
import type { NativeHostHooks } from '../types.ts';

/** The decoder hook that replaces each engine decoder WebAssembly file. */
const DECODER_HOOKS: Readonly<Record<string, keyof NativeHostHooks>> = {
	meshopt_decoder: 'meshoptDecode',
	basis_transcoder: 'ktx2Transcode',
	meshopt_simplifier: 'meshoptSimplify',
	meshopt_encoder: 'meshoptCacheOrder',
	meshopt_clusterizer: 'meshoptBuildMeshlets',
};

/** True when the native decoder hooks replace the decoder WebAssembly file at `url`. */
export function nativeDecoderModule(url: URL): WebAssembly.Module | undefined {
	const name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1).replace(/\.wasm$/, '');
	const hook = DECODER_HOOKS[name];
	if (hook === undefined) return undefined;
	const hooks = nativeHostHooks();
	if (hooks === undefined || typeof hooks[hook] !== 'function') return undefined;
	return new ArrayBuffer(0) as unknown as WebAssembly.Module;
}

/** Reads a decoder hook from the native host, or throws a clear error when it is missing. */
export function requireDecoderHook<K extends keyof NativeHostHooks>(
	name: K,
): NonNullable<NativeHostHooks[K]> {
	const hooks = requireNativeHostHooks();
	const hook = hooks[name];
	if (typeof hook !== 'function')
		throw new Error(`null3D: the native host does not provide the ${name} decoder hook.`);
	return hook as NonNullable<NativeHostHooks[K]>;
}
