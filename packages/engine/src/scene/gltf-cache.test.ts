import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decode } from '../workers/gltf-worker';
import type { DerivedCache } from './derived-cache';
import {
	cachedGltfData,
	type Digest,
	decodeGltfData,
	encodeGltfData,
	GLTF_CACHE_LAYOUT,
	GLTF_CACHE_NAME,
	type GltfKeyFacts,
	gltfCacheKey,
	gltfCacheVersion,
	gltfFileCacheKey,
	sha256Hex,
} from './gltf-cache';
import { cachedGltfFile } from './gltf-cache-load';
import { meshoptDecoder } from './gltf-meshopt';
import { type GltfData, parseGltf, readContainer } from './gltf-parse';

const ROOT = join(import.meta.dirname, '../../../..');
const FUZZ = join(ROOT, 'tests/fixtures/fuzz/gltf');
const URL_OF = 'https://example.com/models/test.glb';

const digest: Digest = (data) => crypto.subtle.digest('SHA-256', data);

/** A namespace of the cache of derived data in memory, which counts its writes. */
function memoryNamespace(): DerivedCache & { entries: Map<string, Uint8Array>; puts: number } {
	const entries = new Map<string, Uint8Array>();
	const namespace = {
		name: GLTF_CACHE_NAME,
		version: gltfCacheVersion('0.0.0'),
		entries,
		puts: 0,
		async get(key: string) {
			return entries.get(key)?.slice();
		},
		async put(key: string, bytes: Uint8Array) {
			namespace.puts++;
			entries.set(key, bytes.slice());
		},
	};
	return namespace;
}

/** Parses a file whose buffers are all inside it. */
function parse(bytes: Uint8Array, url = URL_OF): GltfData {
	return parseGltf(readContainer(bytes, url), new Map(), url);
}

const fixture = (folder: string, name: string) => new Uint8Array(readFileSync(join(folder, name)));

/** The facts of a file that its cache key names. */
async function factsOf(bytes: Uint8Array, changes: Partial<GltfKeyFacts> = {}) {
	return {
		fileHash: await sha256Hex(bytes, digest),
		external: new Map<number, Uint8Array>(),
		url: URL_OF,
		extensions: [],
		...changes,
	} satisfies GltfKeyFacts;
}

describe('the key of a parsed glTF file', () => {
	test('names the file, its buffers, its address, its extensions and the decoded memory cap', async () => {
		const bytes = new Uint8Array([1, 2, 3]);
		const facts = await factsOf(bytes, {
			external: new Map([[0, new Uint8Array([4, 5])]]),
			extensions: ['B', 'A'],
			decodedMemoryMiB: 256,
		});
		const key = await gltfCacheKey(facts, digest);
		expect(key.startsWith(`${await sha256Hex(bytes, digest)}/`)).toBe(true);
		// The parser keeps the handler order in the primitives it returns, so it is part of the key.
		expect(await gltfCacheKey({ ...facts, extensions: ['A', 'B'] }, digest)).not.toBe(key);
		expect([...facts.external.keys()]).toEqual([0]);
	});

	test('differs for another file, other buffer bytes, another address, other extensions or cap', async () => {
		const bytes = new Uint8Array([1, 2, 3]);
		const base = await factsOf(bytes, { external: new Map([[0, new Uint8Array([4])]]) });
		const keys = new Set([
			await gltfCacheKey(base, digest),
			await gltfCacheKey({ ...base, fileHash: await sha256Hex(bytes, digest) }, digest),
			await gltfCacheKey({ ...base, external: new Map([[0, new Uint8Array([5])]]) }, digest),
			await gltfCacheKey({ ...base, url: 'https://example.com/other.glb' }, digest),
			await gltfCacheKey({ ...base, extensions: ['KHR_texture_transform'] }, digest),
			await gltfCacheKey({ ...base, decodedMemoryMiB: 256 }, digest),
		]);
		// The first two entries are the same key, and the other four differ from them.
		expect(keys.size).toBe(5);
	});

	test('keys each buffer by its index and bytes, not by the map order', async () => {
		const first = new Uint8Array([1, 2]);
		const second = new Uint8Array([3, 4]);
		const facts = { fileHash: 'f'.repeat(64), url: URL_OF, extensions: [] };
		const inOrder = await gltfCacheKey(
			{
				...facts,
				external: new Map([
					[0, first],
					[1, second],
				]),
			},
			digest,
		);
		const reversed = await gltfCacheKey(
			{
				...facts,
				external: new Map([
					[1, second],
					[0, first],
				]),
			},
			digest,
		);
		const swapped = await gltfCacheKey(
			{
				...facts,
				external: new Map([
					[0, second],
					[1, first],
				]),
			},
			digest,
		);
		expect(reversed).toBe(inOrder);
		expect(swapped).not.toBe(inOrder);
	});

	test('names the engine version and the layout in its namespace', () => {
		expect(GLTF_CACHE_NAME).toBe('null3d-gltf-parse');
		expect(gltfCacheVersion('1.2.3')).toBe(`1.2.3-${GLTF_CACHE_LAYOUT}`);
		expect(gltfCacheVersion('1.2.3')).not.toBe(gltfCacheVersion('1.2.4'));
	});

	test('hashes a file and the buffers that arrived, and misses a buffer that did not', async () => {
		const file = new Uint8Array([1, 2, 3]);
		const external = new Map([[0, 'https://example.com/buffer.bin']]);
		const buffers = new Map([[0, new Uint8Array([4, 5])]]);
		const key = await gltfFileCacheKey(
			{ file, external, buffers, url: URL_OF, extensions: [] },
			digest,
		);
		const same = await gltfCacheKey(
			{
				fileHash: await sha256Hex(file, digest),
				external: new Map([[0, new Uint8Array([4, 5])]]),
				url: URL_OF,
				extensions: [],
			},
			digest,
		);
		expect(key).toBe(same);
		await expect(
			gltfFileCacheKey({ file, external, buffers: new Map(), url: URL_OF, extensions: [] }, digest),
		).rejects.toThrow();
	});
});

describe('the parsed data of a glTF file', () => {
	test('round-trips a parsed fixture with its arrays, materials, nodes and notes', () => {
		for (const name of [
			'asset-scene.glb',
			'lights.glb',
			'sparse.glb',
			'clusters.glb',
			'morph.glb',
			'needle.glb',
			'stages.glb',
		]) {
			const data = parse(fixture(FUZZ, name));
			expect(decodeGltfData(encodeGltfData(data))).toStrictEqual(data);
		}
	});

	test('round-trips a model with skins and clips', () => {
		const data = parse(fixture(FUZZ, 'arm.glb'));
		expect(data.animation).toBeDefined();
		expect(decodeGltfData(encodeGltfData(data))).toStrictEqual(data);
	});

	test('round-trips the measured meshopt model', async () => {
		const bytes = new Uint8Array(
			readFileSync(join(ROOT, 'tests/pages/assets/models/cluster-terrain.glb')),
		);
		const decoder = await meshoptDecoder(
			new WebAssembly.Module(
				readFileSync(join(ROOT, 'packages/engine/vendor/meshopt/meshopt_decoder.wasm')),
			),
		);
		const data = parseGltf(readContainer(bytes, URL_OF), new Map(), URL_OF, { meshopt: decoder });
		expect(data.meshes).toHaveLength(7);
		const encoded = encodeGltfData(data);
		expect(encoded.byteLength).toBe(2_569_359);
		expect(decodeGltfData(encoded)).toStrictEqual(data);
	});

	test('round-trips a model whose levels and stages are in its extras', () => {
		const data = parse(fixture(FUZZ, 'lod.glb'));
		expect(data.nodes.some((node) => node.levels !== undefined)).toBe(true);
		expect(decodeGltfData(encodeGltfData(data))).toStrictEqual(data);
	});

	test('round-trips every typed array kind, nesting and the optional fields', () => {
		const data = {
			nodes: [
				{
					name: 'root',
					parent: -1,
					transform: new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]),
					mesh: -1,
					light: -1,
					skin: -1,
					visible: false,
					joint: 0,
					moving: true,
					skinned: true,
					morphJoint: -1,
					levels: { meshes: [0], errors: undefined, coverage: undefined },
				},
			],
			meshes: [
				{
					name: 'mesh',
					weights: [0.5],
					targetNames: ['open'],
					primitives: [
						{
							positions: { array: new Float32Array([1, 2, 3]), normalized: false },
							normals: { array: new Int8Array([1, 2, 3]), normalized: true },
							uvs: { array: new Uint8Array([4, 5]), normalized: true },
							uvs1: { array: new Uint16Array([6, 7]), normalized: true },
							colors: { array: new Uint8ClampedArray([8, 9, 10]), normalized: true },
							tangents: { array: new Int16Array([11, 12]), normalized: true },
							joints: { array: new Uint8Array([0, 0, 0, 0]), normalized: false },
							weights: { array: new Uint16Array([1, 0, 0, 0]), normalized: true },
							indices: new Uint32Array([0, 1, 2]),
							material: 0,
							min: [-Infinity, 0, 0] as [number, number, number],
							max: [Infinity, 1, 1] as [number, number, number],
							morph: {
								positions: [new Float32Array([1, 2, 3])],
								normals: [new Float32Array([4, 5, 6])],
								tangents: [new Float32Array([7, 8, 9])],
								colors: [new Float32Array([10, 11, 12, 13])],
							},
							bvh: new Uint8Array([14, 15]),
							occluder: { positions: new Float32Array([1, 2, 3]), indices: new Uint32Array([0]) },
							patches: {
								indices: new Uint32Array([0, 1, 2]),
								bounds: new Float32Array([1, 2, 3, 4]),
								words: new Uint32Array([0, 3, 0, 0]),
								root: 0,
								current: true,
							},
							pieces: {
								triangles: new Uint32Array([1]),
								bounds: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]),
								groups: new Uint8Array([1]),
								groupBounds: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]),
							},
						},
					],
					extensionPrimitives: [
						{
							extensions: [
								{
									name: 'EXT_one',
									json: {
										nested: { list: [1, 'two', true, null, [], {}] },
										zero: -0,
										big: Number.MAX_SAFE_INTEGER,
										nul: '\u0000',
									},
								},
							],
							attributes: { POSITION: new Float32Array([0, 0, 0]) },
							count: 3,
							indices: new Uint16Array([0, 1, 2]),
							mode: 4,
							material: 0,
						},
					],
				},
			],
			materials: [
				{
					name: 'mat',
					unlit: false,
					color: [0.1, 0.2, 0.3],
					opacity: 1,
					alphaMode: 'blend',
					alphaCutoff: 0.5,
					doubleSided: true,
					metalness: 0,
					roughness: 1,
					emissive: [0, 0, 0],
					emissiveIntensity: 1,
					normalScale: 1,
					aoMapIntensity: 1,
					ior: 1.5,
					specularIntensity: 1,
					specularColor: [1, 1, 1],
					dispersion: 0,
					maps: { map: 0 },
					uvTransforms: { map: { offset: [0, 0], repeat: [1, 1], rotation: 0 } },
					transmission: {
						factor: 1,
						thickness: 0,
						attenuationColor: [1, 1, 1],
						attenuationDistance: Infinity,
					},
					diffuseTransmission: {
						factor: 1,
						color: [1, 1, 1],
						thickness: 0,
						attenuationColor: [1, 1, 1],
						attenuationDistance: 1,
					},
					scatter: { radius: 1, color: [0.5, 0.5, 0.5] },
					layers: {
						clearcoat: 1,
						clearcoatRoughness: 1,
						clearcoatNormalScale: 1,
						sheenColor: [1, 1, 1],
						sheenRoughness: 1,
						iridescence: 1,
						iridescenceIor: 1.3,
						iridescenceThicknessRange: [100, 400],
						anisotropy: 1,
						anisotropyRotation: 0,
					},
				},
			],
			textures: [
				{
					image: 0,
					colorSpace: 'srgb',
					uvSet: 0,
					wrap: ['repeat', 'clamp'],
					filter: 'linear',
					mipmaps: true,
				},
			],
			images: [
				{
					url: 'https://example.com/image.png',
					bytes: new Uint8Array([1, 2, 3]),
					source: { url: 'https://example.com/buffer.bin', offset: 0, length: 3 },
					mimeType: 'image/png',
				},
			],
			lights: [{ type: 'spot', color: [1, 1, 1], intensity: 1, range: 0, angle: 1, penumbra: 0.5 }],
			animation: {
				joints: [
					{
						name: 'joint',
						parent: -1,
						translation: [0, 0, 0],
						rotation: [0, 0, 0, 1],
						scale: [1, 1, 1],
						inverseBind: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
						bone: true,
					},
				],
				clips: [
					{
						name: 'clip',
						tracks: [
							{
								joint: 0,
								channel: 'translation',
								interpolation: 'cubic',
								times: new Float32Array([0, 1]),
								values: new Float32Array([0, 0, 0, 1, 1, 1]),
							},
						],
						events: [{ time: 0.5, name: 'step' }],
						properties: [
							{
								target: { kind: 'node', index: 0, value: 'visible' },
								interpolation: 'step',
								components: 1,
								times: new Float32Array([0, 1]),
								values: new Float32Array([1, 0]),
							},
						],
					},
				],
				skins: [[0]],
			},
			notes: ['a note'],
			unread: [{ name: 'KHR_x', addon: '@null3d/x' }],
			lightMaps: [0],
			draco: true,
			shaders: { permutations: ['a'], features: ['skinning'] },
			kinds: {
				i8: new Int8Array([1]),
				u8: new Uint8Array([2]),
				u8c: new Uint8ClampedArray([3]),
				i16: new Int16Array([4]),
				u16: new Uint16Array([5]),
				i32: new Int32Array([6]),
				u32: new Uint32Array([7]),
				f32: new Float32Array([8.5]),
				f64: new Float64Array([9.5]),
				big: new BigInt64Array([10n]),
				ubig: new BigUint64Array([11n]),
				offsetView: (() => {
					const backing = new Float32Array([99, 1.5, 2.5, 3.5, 99]);
					return new Float32Array(backing.buffer, 4, 3);
				})(),
				nan: Number.NaN,
				infinity: Number.POSITIVE_INFINITY,
				zero: -0,
				safe: Number.MAX_SAFE_INTEGER,
				emptyArray: [],
				emptyObject: {},
				nul: '\u0000',
				lone: '\uD800',
				'\uDC00': 'lone key',
			},
		} as unknown as GltfData;
		expect(decodeGltfData(encodeGltfData(data))).toStrictEqual(data);
	});

	test('round-trips a large array', () => {
		const values = new Float32Array(100_000);
		for (let k = 0; k < values.length; k++) values[k] = k / 3;
		const data = {
			nodes: [],
			meshes: [],
			materials: [],
			textures: [],
			images: [],
			lights: [],
			notes: [],
			lightMaps: [],
			animation: {
				joints: [
					{
						name: '',
						parent: -1,
						translation: [0, 0, 0],
						rotation: [0, 0, 0, 1],
						scale: [1, 1, 1],
						inverseBind: values,
					},
				],
				clips: [],
				skins: [],
			},
		} as unknown as GltfData;
		expect(decodeGltfData(encodeGltfData(data))).toStrictEqual(data);
	});

	test('refuses another mark, another layout, a cut entry and trailing bytes', () => {
		const data = parse(fixture(FUZZ, 'lights.glb'));
		const bytes = encodeGltfData(data);
		const otherMark = bytes.slice();
		new DataView(otherMark.buffer).setUint32(0, 0, true);
		expect(() => decodeGltfData(otherMark)).toThrow();
		const otherLayout = bytes.slice();
		new DataView(otherLayout.buffer).setUint32(4, GLTF_CACHE_LAYOUT + 1, true);
		expect(() => decodeGltfData(otherLayout)).toThrow();
		expect(() => decodeGltfData(bytes.slice(0, bytes.length - 1))).toThrow();
		const trailing = new Uint8Array(bytes.length + 1);
		trailing.set(bytes);
		expect(() => decodeGltfData(trailing)).toThrow();
	});
});

describe('the cached parse of a glTF file', () => {
	test('keys the handler order, and each hit returns the order it was parsed with', async () => {
		// One primitive carries two extensions that the handlers read. Its parsed data lists them
		// in the order the parser walks the handler list.
		const file = new TextEncoder().encode(
			JSON.stringify({
				asset: { version: '2.0' },
				buffers: [
					{
						uri: `data:application/octet-stream;base64,${'A'.repeat(48)}`,
						byteLength: 36,
					},
				],
				bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
				accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
				materials: [{}],
				meshes: [
					{
						primitives: [
							{
								attributes: { POSITION: 0 },
								material: 0,
								extensions: { EXT_one: { one: 1 }, EXT_two: { two: 2 } },
							},
						],
					},
				],
				nodes: [{ mesh: 0 }],
				scenes: [{ nodes: [0] }],
				scene: 0,
			}),
		);
		const orders = [
			['EXT_one', 'EXT_two'],
			['EXT_two', 'EXT_one'],
		];
		const parseWith = (handled: string[]) =>
			parseGltf(readContainer(file, URL_OF, handled), new Map(), URL_OF, {}, handled);
		const orderOf = (data: GltfData) =>
			data.meshes[0]?.extensionPrimitives?.[0]?.extensions.map(({ name }) => name);
		const [first, second] = orders.map(parseWith) as [GltfData, GltfData];
		expect(orderOf(first)).toEqual(orders[0]);
		expect(orderOf(second)).toEqual(orders[1]);

		const container = readContainer(file, URL_OF);
		const keys = orders.map(
			async (extensions) =>
				await gltfFileCacheKey(
					{ file, external: container.external, buffers: new Map(), url: URL_OF, extensions },
					digest,
				),
		);
		const [firstKey, secondKey] = await Promise.all(keys);
		expect(firstKey).not.toBe(secondKey);

		const cache = memoryNamespace();
		await cache.put(firstKey as string, encodeGltfData(first));
		await cache.put(secondKey as string, encodeGltfData(second));
		const hit = (key: string) =>
			cachedGltfData(cache, key, () => {
				throw new Error('the hit parsed the file again');
			});
		expect(orderOf(await hit(firstKey as string))).toEqual(orders[0]);
		expect(orderOf(await hit(secondKey as string))).toEqual(orders[1]);
	});

	test('writes one entry, then reads it and skips the parse', async () => {
		const cache = memoryNamespace();
		const bytes = fixture(FUZZ, 'asset-scene.glb');
		const fileHash = await sha256Hex(bytes, digest);
		const key = await gltfCacheKey(
			{ fileHash, external: new Map(), url: URL_OF, extensions: [] },
			digest,
		);
		const first = parse(bytes);
		expect(await cachedGltfData(cache, key, () => first)).toStrictEqual(first);
		expect(cache.puts).toBe(1);
		expect(cache.entries.size).toBe(1);
		let parsed = 0;
		const data = await cachedGltfData(cache, key, () => {
			parsed++;
			throw new Error('the hit parsed the file again');
		});
		expect(parsed).toBe(0);
		expect(data).toStrictEqual(first);
		expect(cache.puts).toBe(1);
	});

	test('misses a corrupt entry, parses the file and writes it over', async () => {
		const cache = memoryNamespace();
		const bytes = fixture(FUZZ, 'lights.glb');
		const fileHash = await sha256Hex(bytes, digest);
		const key = await gltfCacheKey(
			{ fileHash, external: new Map(), url: URL_OF, extensions: [] },
			digest,
		);
		await cache.put(key, new Uint8Array([1, 2, 3]));
		let parsed = 0;
		const data = parse(bytes);
		expect(
			await cachedGltfData(cache, key, () => {
				parsed++;
				return data;
			}),
		).toStrictEqual(data);
		expect(parsed).toBe(1);
		expect(cache.puts).toBe(2);
	});

	test('parses with the cache off, and writes nothing when the parse fails', async () => {
		const bytes = fixture(FUZZ, 'lights.glb');
		const data = parse(bytes);
		let parsed = 0;
		expect(
			await cachedGltfData(undefined, 'key', () => {
				parsed++;
				return data;
			}),
		).toStrictEqual(data);
		expect(parsed).toBe(1);

		const cache = memoryNamespace();
		await expect(
			cachedGltfData(cache, 'key', () => {
				throw new Error('E1416');
			}),
		).rejects.toThrow('E1416');
		expect(cache.puts).toBe(0);
		expect(cache.entries.size).toBe(0);
	});

	test('parses a file when no store answers, as a browser without storage does', async () => {
		const bytes = fixture(FUZZ, 'lights.glb');
		const data = parse(bytes);
		expect(
			await cachedGltfFile(
				{ file: bytes.slice().buffer, url: URL_OF, extensions: [] },
				readContainer(bytes, URL_OF),
				new Map(),
				() => data,
			),
		).toStrictEqual(data);
	});

	test('decodes an image on a hit, as the worker does on every load', async () => {
		const cache = memoryNamespace();
		const data = {
			nodes: [],
			meshes: [],
			materials: [],
			textures: [
				{
					image: 0,
					colorSpace: 'srgb',
					uvSet: 0,
					wrap: ['repeat', 'repeat'],
					filter: 'linear',
					mipmaps: true,
				},
			],
			images: [{ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' }],
			lights: [],
			notes: [],
			lightMaps: [],
		} as unknown as GltfData;
		expect(await cachedGltfData(cache, 'image', () => data)).toStrictEqual(data);
		const hit = await cachedGltfData(cache, 'image', () => {
			throw new Error('the hit parsed the file again');
		});
		expect(hit.images[0]?.bytes).toEqual(new Uint8Array([1, 2, 3]));
		const bitmap = { width: 1, height: 1 } as unknown as ImageBitmap;
		const thread = globalThis as unknown as { createImageBitmap?: typeof createImageBitmap };
		const saved = thread.createImageBitmap;
		let made = 0;
		thread.createImageBitmap = (async (blob: Blob, options: ImageBitmapOptions) => {
			made++;
			expect(blob.type).toBe('image/png');
			expect(options.colorSpaceConversion).toBe('default');
			expect(options.premultiplyAlpha).toBe('none');
			return bitmap;
		}) as unknown as typeof createImageBitmap;
		try {
			expect(await decode(hit, 0, 'srgb')).toBe(bitmap);
			expect(made).toBe(1);
		} finally {
			if (saved) thread.createImageBitmap = saved;
			else delete thread.createImageBitmap;
		}
	});
});
