// The addresses of the glTF decoders. Each keeps the literal form that bundlers read, so the builds
// ship the file beside the engine's code.

/** meshoptimizer's glTF decoder. */
export const meshoptDecoderUrl = new URL(
	'../../../vendor/meshopt/meshopt_decoder.wasm',
	import.meta.url,
);

/** Draco's glTF decoder. */
export const dracoDecoderUrl = new URL(
	'../../../vendor/draco/draco_decoder_gltf.wasm',
	import.meta.url,
);
