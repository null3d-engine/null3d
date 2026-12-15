import { describe, expect, test } from 'bun:test';
import {
	areaLightTablesUrl,
	basisTranscoderUrl,
	coreFiles,
	dracoDecoderUrl,
	meshoptClusterizerUrl,
	meshoptDecoderUrl,
	meshoptEncoderUrl,
	meshoptSimplifierUrl,
} from './assets.ts';

describe('asset URL host service', () => {
	test('names the engine core and decoder files', () => {
		expect(coreFiles.threaded.glue.pathname).toEndWith('/dist/wasm/threaded/null3d.js');
		expect(coreFiles.threaded.wasm.pathname).toEndWith('/dist/wasm/threaded/null3d_bg.wasm');
		expect(coreFiles.single.glue.pathname).toEndWith('/dist/wasm/single/null3d.js');
		expect(coreFiles.single.wasm.pathname).toEndWith('/dist/wasm/single/null3d_bg.wasm');
		expect(meshoptDecoderUrl.pathname).toEndWith('/vendor/meshopt/meshopt_decoder.wasm');
		expect(dracoDecoderUrl.pathname).toEndWith('/vendor/draco/draco_decoder_gltf.wasm');
		expect(basisTranscoderUrl.pathname).toEndWith('/vendor/basis/basis_transcoder.wasm');
		expect(meshoptSimplifierUrl.pathname).toEndWith('/vendor/meshopt/meshopt_simplifier.wasm');
		expect(meshoptEncoderUrl.pathname).toEndWith('/vendor/meshopt/meshopt_encoder.wasm');
		expect(meshoptClusterizerUrl.pathname).toEndWith('/vendor/meshopt/meshopt_clusterizer.wasm');
		expect(areaLightTablesUrl.pathname).toEndWith('/vendor/ltc/area-light-tables.bin');
	});
});
