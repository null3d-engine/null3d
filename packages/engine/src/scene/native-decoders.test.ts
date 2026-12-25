import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GROUP_CONE_WEIGHT, GROUP_TRIANGLES, GROUP_VERTICES } from '../../levels/pieces.js';
import { nativeDecoderModule } from '../host/services/decoders.native';
import { meshoptDecoder } from './gltf-meshopt.native';
import { BC7, readKtx2Header, transcodedBytes } from './ktx2-file';
import { run as nativeKtx2Transcode } from './ktx2-transcode.native';
import { levelMeshopt } from './level-meshopt.native';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

function withHooks<T>(hooks: Record<string, unknown>, run: () => T): T {
	GLOBALS.__null3dHost = hooks;
	try {
		return run();
	} finally {
		if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
		else GLOBALS.__null3dHost = PREVIOUS_HOST;
	}
}

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

const KTX2_FIXTURE = join(
	import.meta.dirname,
	'../../../../tests/fixtures/fuzz/ktx2/quarters-etc1s.ktx2',
);

describe('native decoder wrappers', () => {
	test('replace each decoder wasm file with the native decoder hooks', () => {
		const hooks = {
			meshoptDecode() {},
			meshoptSimplify() {},
			meshoptCacheOrder() {},
			meshoptBuildMeshlets() {},
			ktx2Transcode() {},
		};
		withHooks(hooks, () => {
			for (const file of [
				'native/decoders/meshopt_decoder',
				'native/decoders/basis_transcoder',
				'native/decoders/meshopt_simplifier',
				'native/decoders/meshopt_encoder',
				'native/decoders/meshopt_clusterizer',
			])
				expect(
					nativeDecoderModule(new URL(`https://appassets.androidplatform.net/${file}`)),
				).toBeInstanceOf(ArrayBuffer);
			for (const file of [
				'vendor/meshopt/meshopt_decoder.wasm',
				'basis_transcoder.wasm',
				'assets/meshopt_decoder.wasm',
				'native/decoders/unknown',
			])
				expect(
					nativeDecoderModule(new URL(`https://appassets.androidplatform.net/${file}`)),
				).toBeUndefined();
		});
		withHooks({}, () => {
			expect(() =>
				nativeDecoderModule(
					new URL('https://appassets.androidplatform.net/native/decoders/meshopt_decoder'),
				),
			).toThrow(/meshoptDecode/);
		});
	});

	test('decode meshopt buffers through meshoptDecode', async () => {
		const calls: unknown[] = [];
		const decode = await withHooks(
			{
				meshoptDecode(
					source: Uint8Array,
					count: number,
					stride: number,
					mode: string,
					filter?: string,
				) {
					calls.push([Array.from(source), count, stride, mode, filter]);
					return new Uint8Array([1, 2, 3, 4, 5, 6]).buffer;
				},
			},
			() => meshoptDecoder(),
		);
		const target = new Uint8Array(6);
		decode(target, 2, 3, new Uint8Array([9, 8, 7]), 'ATTRIBUTES', 'NONE');
		expect(calls).toEqual([[[9, 8, 7], 2, 3, 'ATTRIBUTES', 'NONE']]);
		expect([...target]).toEqual([1, 2, 3, 4, 5, 6]);
		await expect(withHooks({}, () => meshoptDecoder())).rejects.toThrow(/meshoptDecode/);
	});

	test('map simplifier, cache order and clusterizer through their hooks', async () => {
		const calls: Record<string, unknown>[] = [];
		const simplifyHook = (
			indices: Uint32Array,
			positions: Float32Array,
			positionsStride: number,
			attributes: Float32Array,
			attributesStride: number,
			weights: Float32Array,
			lock: Uint8Array | null,
			targetIndexCount: number,
			targetError: number,
			options: number,
		) => {
			calls.push({
				kind: 'simplify',
				indices: [...indices],
				positions: [...positions],
				positionsStride,
				attributes: [...attributes],
				attributesStride,
				weights: [...weights],
				lock: lock === null ? null : [...lock],
				targetIndexCount,
				targetError,
				options,
			});
			return { indices: new Uint32Array([0, 1, 2]).buffer, error: 0.25 };
		};
		const cacheHook = (indices: Uint32Array) => {
			calls.push({ kind: 'cache', indices: [...indices] });
			return new Uint32Array([2, 0, 1]).buffer;
		};
		const meshletHook = (
			indices: Uint32Array,
			positions: Float32Array,
			positionsStride: number,
			maxVertices: number,
			minTriangles: number,
			maxTriangles: number,
			coneWeight: number,
			splitFactor: number,
		) => {
			calls.push({
				kind: 'meshlets',
				indices: [...indices],
				positions: [...positions],
				positionsStride,
				maxVertices,
				minTriangles,
				maxTriangles,
				coneWeight,
				splitFactor,
			});
			return {
				meshlets: new Uint32Array([0, 0, 3, 1]).buffer,
				vertices: new Uint32Array([10, 20, 30]).buffer,
				triangles: new Uint8Array([0, 1, 2]).buffer,
			};
		};
		const meshopt = await withHooks(
			{
				meshoptSimplify: simplifyHook,
				meshoptCacheOrder: cacheHook,
				meshoptBuildMeshlets: meshletHook,
				heapBytes: () => 0,
			},
			() => levelMeshopt(),
		);
		expect(meshopt.heapBytes()).toBe(0);
		const lock = new Uint8Array([1, 0, 1]);
		const [indices, error] = meshopt.simplifyWithAttributes(
			new Uint32Array([0, 1, 2]),
			new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
			3,
			new Float32Array([0, 0, 0, 0, 0, 0]),
			2,
			[1, 2],
			lock,
			6,
			0.01,
			['LockBorder', 'Permissive'],
		);
		expect([...indices]).toEqual([0, 1, 2]);
		expect(error).toBe(0.25);
		expect(calls.at(-1)).toEqual({
			kind: 'simplify',
			indices: [0, 1, 2],
			positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
			positionsStride: 3,
			attributes: [0, 0, 0, 0, 0, 0],
			attributesStride: 2,
			weights: [1, 2],
			lock: [1, 0, 1],
			targetIndexCount: 6,
			targetError: 0.01,
			options: 33,
		});
		expect([...meshopt.cacheOrder(new Uint32Array([0, 1, 2]))]).toEqual([2, 0, 1]);
		expect(calls.at(-1)).toEqual({ kind: 'cache', indices: [0, 1, 2] });
		const grouped = meshopt.clusterOrder(
			new Uint32Array([0, 1, 2]),
			new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
		);
		expect([...grouped.indices]).toEqual([10, 20, 30]);
		expect([...grouped.counts]).toEqual([1]);
		expect(calls.at(-1)).toEqual({
			kind: 'meshlets',
			indices: [0, 1, 2],
			positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
			positionsStride: 3,
			maxVertices: GROUP_VERTICES,
			minTriangles: GROUP_TRIANGLES,
			maxTriangles: GROUP_TRIANGLES,
			coneWeight: GROUP_CONE_WEIGHT,
			splitFactor: 0,
		});
	});

	test('reports zero heap bytes when the host has no heapBytes hook', async () => {
		const meshopt = await withHooks(
			{
				meshoptSimplify() {},
				meshoptCacheOrder() {},
				meshoptBuildMeshlets() {},
			},
			() => levelMeshopt(),
		);
		expect(meshopt.heapBytes()).toBe(0);
	});

	test('reports a clear error for each missing level decoder hook', async () => {
		const all: Record<string, unknown> = {
			meshoptSimplify() {},
			meshoptCacheOrder() {},
			meshoptBuildMeshlets() {},
			heapBytes: () => 0,
		};
		for (const name of ['meshoptSimplify', 'meshoptCacheOrder', 'meshoptBuildMeshlets']) {
			const hooks = { ...all };
			delete hooks[name];
			await expect(withHooks(hooks, () => levelMeshopt())).rejects.toThrow(
				new RegExp(`does not provide the ${name} decoder hook`),
			);
		}
	});

	test('transcode KTX2 files through ktx2Transcode', async () => {
		const file = readFileSync(KTX2_FIXTURE);
		const bytes = new Uint8Array(file);
		const header = readKtx2Header(bytes);
		const expected = transcodedBytes(
			BC7.format,
			header.width,
			header.height,
			header.levels,
			header.layers,
		);
		const calls: unknown[] = [];
		const output = await withHooks(
			{
				ktx2Transcode(source: Uint8Array, options: unknown) {
					calls.push([Array.from(source), options]);
					return new ArrayBuffer(expected);
				},
			},
			() =>
				nativeKtx2Transcode(
					{
						file: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
						format: BC7.transcoder,
						levels: header.levels,
						layers: header.layers,
						maxSize: 4096,
					},
					() => {
						throw new Error('native transcode must not load a module');
					},
				),
		);
		expect(calls.length).toBe(1);
		expect(calls[0]).toEqual([
			Array.from(bytes),
			{
				format: BC7.transcoder,
				levels: header.levels,
				layers: header.layers,
				maxSize: 4096,
			},
		]);
		const result = output as { output: ArrayBuffer; transfer?: Transferable[] };
		expect(result.output.byteLength).toBe(expected);
		expect(result.transfer).toEqual([result.output]);
		await expect(
			withHooks(
				{
					ktx2Transcode() {
						return new ArrayBuffer(expected - 1);
					},
				},
				() =>
					nativeKtx2Transcode({
						file: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
						format: BC7.transcoder,
						levels: header.levels,
						layers: header.layers,
						maxSize: 4096,
					}),
			),
		).rejects.toThrow(new RegExp(`wrote ${expected - 1} bytes.*${expected}`));
	});
});
