import { describe, expect, test } from 'bun:test';
import { areaLightTablesUrl } from './area-light-assets.ts';
import { coreFiles } from './assets.ts';
import { dracoDecoderUrl, meshoptDecoderUrl } from './gltf-assets.ts';
import { basisTranscoderUrl } from './ktx2-assets.ts';
import { meshoptClusterizerUrl, meshoptEncoderUrl, meshoptSimplifierUrl } from './level-assets.ts';

describe('asset URL host service', () => {
	test('names the engine core and decoder files', () => {
		expect(coreFiles.threaded.glue.pathname).toEndWith('/dist/wasm/threaded/null3d.js');
		expect(coreFiles.threaded.wasm.webgpu.pathname).toEndWith(
			'/dist/wasm/threaded/null3d_bg-webgpu.wasm',
		);
		expect(coreFiles.threaded.wasm.webgl2.pathname).toEndWith(
			'/dist/wasm/threaded/null3d_bg-webgl2.wasm',
		);
		expect(coreFiles.single.glue.pathname).toEndWith('/dist/wasm/single/null3d.js');
		expect(coreFiles.single.wasm.webgpu.pathname).toEndWith(
			'/dist/wasm/single/null3d_bg-webgpu.wasm',
		);
		expect(coreFiles.single.wasm.webgl2.pathname).toEndWith(
			'/dist/wasm/single/null3d_bg-webgl2.wasm',
		);
		expect(meshoptDecoderUrl.pathname).toEndWith('/vendor/meshopt/meshopt_decoder.wasm');
		expect(dracoDecoderUrl.pathname).toEndWith('/vendor/draco/draco_decoder_gltf.wasm');
		expect(basisTranscoderUrl.pathname).toEndWith('/vendor/basis/basis_transcoder.wasm');
		expect(meshoptSimplifierUrl.pathname).toEndWith('/vendor/meshopt/meshopt_simplifier.wasm');
		expect(meshoptEncoderUrl.pathname).toEndWith('/vendor/meshopt/meshopt_encoder.wasm');
		expect(meshoptClusterizerUrl.pathname).toEndWith('/vendor/meshopt/meshopt_clusterizer.wasm');
		expect(areaLightTablesUrl.pathname).toEndWith('/vendor/ltc/area-light-tables.bin');
	});
});
