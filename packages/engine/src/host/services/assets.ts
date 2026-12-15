// The engine's own module assets. Each address keeps the literal form that bundlers read, so the
// builds ship the engine core, the decoders and the area light tables beside its code.

/** The engine core's glue and WebAssembly file for each build. */
export const coreFiles = {
	threaded: {
		glue: new URL('../../../dist/wasm/threaded/null3d.js', import.meta.url),
		wasm: new URL('../../../dist/wasm/threaded/null3d_bg.wasm', import.meta.url),
	},
	single: {
		glue: new URL('../../../dist/wasm/single/null3d.js', import.meta.url),
		wasm: new URL('../../../dist/wasm/single/null3d_bg.wasm', import.meta.url),
	},
} as const;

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

/** Basis Universal's KTX2 transcoder. */
export const basisTranscoderUrl = new URL(
	'../../../vendor/basis/basis_transcoder.wasm',
	import.meta.url,
);

/** meshoptimizer's simplifier. */
export const meshoptSimplifierUrl = new URL(
	'../../../vendor/meshopt/meshopt_simplifier.wasm',
	import.meta.url,
);

/** meshoptimizer's vertex cache encoder. */
export const meshoptEncoderUrl = new URL(
	'../../../vendor/meshopt/meshopt_encoder.wasm',
	import.meta.url,
);

/** meshoptimizer's clusterizer. */
export const meshoptClusterizerUrl = new URL(
	'../../../vendor/meshopt/meshopt_clusterizer.wasm',
	import.meta.url,
);

/** The area light lookup tables. */
export const areaLightTablesUrl = new URL(
	'../../../vendor/ltc/area-light-tables.bin',
	import.meta.url,
);
