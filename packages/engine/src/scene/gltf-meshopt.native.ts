// The native meshopt decoder: the engine's WebAssembly decoder wrapper is replaced by the native
// host's meshoptDecode hook, which decodes the same buffer views through meshoptimizer's C++ code.

import { requireDecoderHook } from '../host/services/decoders.native';
import type { MeshoptDecode } from './gltf-parse';

/** The decoder, backed by the native host hook. */
export async function meshoptDecoder(_module?: unknown): Promise<MeshoptDecode> {
	const decode = requireDecoderHook('meshoptDecode');
	return (target, count, stride, source, mode, filter) => {
		const decoded = decode(source, count, stride, mode, filter);
		target.set(new Uint8Array(decoded));
	};
}
