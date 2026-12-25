// The address of the KTX2 transcoder. It keeps the literal form that bundlers read, so the builds
// ship the file beside the engine's code.

/** Basis Universal's KTX2 transcoder. */
export const basisTranscoderUrl = new URL(
	'../../../vendor/basis/basis_transcoder.wasm',
	import.meta.url,
);
