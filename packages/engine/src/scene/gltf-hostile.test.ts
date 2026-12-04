// Small hostile glTF files, built in code, that can hang the glTF worker or make it allocate far
// more than the file holds. Each must fail fast with E1416 and a reason that names its part.

import { describe, expect, test } from 'bun:test';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { shippedDecoder } from '../../../../tests/lib/meshopt-checks';
import { armBuilder, GltfBuilder, type GltfJson } from '../../../../tests/pages/lib/gltf-files';
import {
	avifHeader,
	jpegHeader,
	pngHeader,
	webpHeader,
} from '../../../../tests/pages/lib/image-headers';
import { fileLimitsWithCap, modelAllowance } from './file-limits';
import {
	CLUSTERS_VERSION,
	type GltfData,
	GltfError,
	MAX_PATCH_DEPTH,
	parseGltf,
	READ_EXTENSIONS,
	readContainer,
} from './gltf-parse';

const URL_OF = 'https://example.com/models/hostile.glb';

/** How long any of these files may take to parse or fail, in milliseconds. */
const QUICK_MS = 1500;

/** Parses a file whose buffers are all inside it, and checks that it took little time. */
function parse(file: Uint8Array, decoders?: Parameters<typeof parseGltf>[3]): GltfData {
	const start = performance.now();
	try {
		return parseGltf(readContainer(file, URL_OF), new Map(), URL_OF, decoders);
	} finally {
		expect(performance.now() - start).toBeLessThan(QUICK_MS);
	}
}

/** The code and message of the error that parsing a file throws. */
function refusal(file: Uint8Array, decoders?: Parameters<typeof parseGltf>[3]): [string, string] {
	try {
		parse(file, decoders);
	} catch (error) {
		if (error instanceof GltfError) return [error.code, error.message];
		throw error;
	}
	throw new Error('the file parsed');
}

/** A triangle whose POSITION accessor the test then changes. */
function triangle(): { b: GltfBuilder; positions: GltfJson } {
	const b = new GltfBuilder();
	const at = b.positions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
	b.node({ mesh: b.mesh([{ attributes: { POSITION: at } }]) });
	return { b, positions: b.json.accessors[at] };
}

/** A POSITION accessor of `count` vertices with no buffer view, which glTF fills with zeros. */
function zeros(b: GltfBuilder, count: number, componentType = 5126): number {
	return (
		b.json.accessors.push({
			componentType,
			count,
			type: 'VEC3',
			min: [0, 0, 0],
			max: [0, 0, 0],
		}) - 1
	);
}

describe('names that every JavaScript object has', () => {
	for (const type of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty'])
		test(`an accessor of the type "${type}" is refused at once, at any count`, () => {
			const { b, positions } = triangle();
			positions.type = type;
			positions.count = 0x7fffffff;
			positions.byteStride = 12;
			const [code, message] = refusal(b.glb());
			expect(code).toBe('E1416');
			expect(message).toBe(`accessor 0 has the type ${type}`);
		});

	test('a channel path and an interpolation named "constructor" are refused', () => {
		const path = armBuilder();
		path.json.animations[0].channels[0].target.path = 'constructor';
		expect(refusal(path.glb())[1]).toContain('has the path constructor');
		const interpolation = armBuilder();
		interpolation.json.animations[0].samplers[0].interpolation = 'constructor';
		expect(refusal(interpolation.glb())[1]).toContain('has the interpolation constructor');
	});

	test('a meshopt mode and filter named "constructor" are refused', async () => {
		const decode = await shippedDecoder();
		for (const [field, words] of [
			['mode', 'has the mode constructor'],
			['filter', 'has the filter constructor'],
		] as const) {
			const b = new GltfBuilder().uses('EXT_meshopt_compression', true);
			const data = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(48), 3, 16, 'ATTRIBUTES');
			const view = b.meshoptView(data, { count: 3, byteStride: 16, mode: 'ATTRIBUTES' });
			b.json.bufferViews[view].extensions.EXT_meshopt_compression[field] = 'constructor';
			const at = b.accessorOf(view, 5126, 3, 3, { min: [0, 0, 0], max: [0, 0, 0], byteStride: 16 });
			b.node({ mesh: b.mesh([{ attributes: { POSITION: at } }]) });
			expect(refusal(b.glb(), { meshopt: decode })[1]).toContain(words);
		}
	});
});

describe("a file's total allocation", () => {
	test('primitives that name one accessor share one copy of it', () => {
		const b = new GltfBuilder();
		const shared = zeros(b, 999_999);
		b.node({
			mesh: b.mesh(Array.from({ length: 50 }, () => ({ attributes: { POSITION: shared } }))),
		});
		const [mesh] = parse(b.glb()).meshes;
		const arrays = new Set(mesh?.primitives.map((p) => p.positions.array));
		expect(mesh?.primitives).toHaveLength(50);
		expect(arrays.size).toBe(1);
	});

	test('accessors filled with zeros stop at what a file of its size may decode to', () => {
		const b = new GltfBuilder();
		const primitives = Array.from({ length: 50 }, () => ({
			attributes: { POSITION: zeros(b, 999_999) },
		}));
		b.node({ mesh: b.mesh(primitives) });
		const file = b.glb();
		expect(file.length).toBeLessThan(8192);
		const [code, message] = refusal(file);
		expect(code).toBe('E1416');
		expect(message).toContain('that a file of its size may decode to');
	});

	test("a triangle strip's list counts against the file's limit", () => {
		const b = new GltfBuilder();
		b.node({ mesh: b.mesh([{ mode: 5, attributes: { POSITION: zeros(b, 5_000_000, 5121) } }]) });
		const [code, message] = refusal(b.glb());
		expect(code).toBe('E1416');
		expect(message).toContain("primitive 0's triangles would bring");
	});

	test('meshopt data that decodes to far more than its file stops at the limit', async () => {
		const decode = await shippedDecoder();
		const b = new GltfBuilder().uses('EXT_meshopt_compression', true);
		const count = 2_097_150;
		const data = MeshoptEncoder.encodeGltfBuffer(
			new Uint8Array(count * 16),
			count,
			16,
			'ATTRIBUTES',
		);
		const primitives = Array.from({ length: 6 }, () => {
			const view = b.meshoptView(data, { count, byteStride: 16, mode: 'ATTRIBUTES' });
			const at = b.accessorOf(view, 5126, count, 3, { min: [0, 0, 0], max: [0, 0, 0] });
			b.json.bufferViews[view].byteStride = 16;
			return { attributes: { POSITION: at } };
		});
		b.node({ mesh: b.mesh(primitives) });
		const file = b.glb();
		expect(count * 16 * 6).toBeGreaterThan(modelAllowance(file.length));
		const [code, message] = refusal(file, { meshopt: decode });
		expect(code).toBe('E1416');
		expect(message).toContain('would bring what the file decodes to');
	});

	test('morph targets that leave an attribute out count the zeros they stand for', () => {
		const b = new GltfBuilder();
		const positions = zeros(b, 999_999);
		const moved = zeros(b, 999_999);
		const targets = [
			{ POSITION: moved, NORMAL: moved },
			...Array.from({ length: 10 }, () => ({ POSITION: moved })),
		];
		b.node({ mesh: b.mesh([{ attributes: { POSITION: positions, NORMAL: moved }, targets }]) });
		const [code, message] = refusal(b.glb());
		expect(code).toBe('E1416');
		expect(message).toMatch(/target \d+ NORMAL would bring/);
	});
});

describe('the parent loop check', () => {
	/** A chain of `n` nodes, each the only child of the one before. */
	function chain(n: number): GltfBuilder {
		const b = new GltfBuilder();
		for (let k = 0; k < n; k++) b.json.nodes.push(k + 1 < n ? { children: [k + 1] } : {});
		b.json.scenes[0].nodes.push(0);
		return b;
	}

	test('a chain of 100,000 nodes parses in linear time', () => {
		expect(parse(chain(100_000).gltf()).nodes).toHaveLength(100_000);
	});

	test('a loop below a long chain names a node of the loop', () => {
		const b = chain(50_000);
		// Nodes 50,000 to 50,002 form a loop of their own, which no scene node reaches.
		b.json.nodes.push({ children: [50_001] }, { children: [50_002] }, { children: [50_000] });
		const [code, message] = refusal(b.gltf());
		expect(code).toBe('E1416');
		expect(message).toMatch(/^node 5000[012] is in a loop of parents$/);
	});
});

describe('a hostile tree of cluster patches', () => {
	/** A triangle with a tree of `count` patches, each the child of the one before. */
	function chainTree(count: number): Uint8Array {
		const { b } = triangle();
		const indices = new Uint32Array(count * 3);
		const bounds = new Float32Array(count * 4);
		const words = new Uint32Array(count * 4);
		for (let k = 0; k < count; k++) {
			indices.set([0, 1, 2], k * 3);
			bounds[k * 4 + 3] = 1;
			// The root's parent is 0; each other patch names the place of the one before, plus one.
			words.set([k * 3, 3, k, 0], k * 4);
		}
		const primitive = (b.json.meshes[0] as GltfJson).primitives[0] as GltfJson;
		primitive.extensions = {
			NULL3D_clusters: {
				indices: b.accessor(indices, 1),
				bounds: b.accessor(bounds, 4),
				patches: b.accessor(words, 4),
				root: 0,
				version: CLUSTERS_VERSION,
			},
		};
		return b.glb();
	}

	test('a chain of patches past the depth bound fails fast', () => {
		const [code, message] = refusal(chainTree(MAX_PATCH_DEPTH + 2));
		expect(code).toBe('E1416');
		expect(message).toMatch(/deeper than 64/);
	});
});

describe('bounds of normalized positions', () => {
	test('min and max of normalized integers scale as the shaders read them, as three.js does', () => {
		const b = new GltfBuilder().uses('KHR_mesh_quantization', true);
		const signed = b.positions(new Int16Array([0, 0, 0, 32767, 0, 0, 0, -32767, 16384]), {
			normalized: true,
		});
		const bytes = b.positions(new Uint8Array([0, 0, 0, 255, 51, 0, 0, 0, 255]), {
			normalized: true,
		});
		b.node({
			mesh: b.mesh([{ attributes: { POSITION: signed } }, { attributes: { POSITION: bytes } }]),
		});
		const [first, second] = parse(b.glb()).meshes[0]?.primitives ?? [];
		expect(first?.min).toEqual([0, -1, 0]);
		expect(first?.max[0]).toBe(1);
		expect(first?.max[2]).toBeCloseTo(0.5, 4);
		expect(second?.min).toEqual([0, 0, 0]);
		expect(second?.max).toEqual([1, 0.2, 1]);
	});
});

describe('images that claim more pixels than a texture holds', () => {
	/** A box whose materials each map one of `images`, embedded in the file. */
	function textured(images: Uint8Array[], mimeType = 'image/png'): Uint8Array {
		const b = new GltfBuilder();
		const positions = b.positions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
		b.json.images = images.map((bytes) => ({ bufferView: b.view(bytes), mimeType }));
		b.json.textures = images.map((_, k) => ({ source: k }));
		const primitives = images.map((_, k) => ({
			attributes: { POSITION: positions },
			material: b.material({ pbrMetallicRoughness: { baseColorTexture: { index: k } } }),
		}));
		b.node({ mesh: b.mesh(primitives) });
		return b.glb();
	}

	test('a 33-byte PNG that claims 65,536 x 65,536 pixels fails before the worker decodes it', () => {
		const [code, message] = refusal(textured([pngHeader(65536, 65536)]));
		expect(code).toBe('E1416');
		expect(message).toBe(
			'image 0 cannot become a texture: its header gives 65536 x 65536 pixels, larger than the 4096 a side that it may have',
		);
		expect(refusal(textured([jpegHeader(8192, 64)], 'image/jpeg'))[1]).toContain('8192 x 64');
	});

	test('WebP and AVIF images that claim too many pixels fail the same way', () => {
		for (const [bytes, mimeType] of [
			[webpHeader(16383, 16383, 'lossless'), 'image/webp'],
			[webpHeader(1, 65536), 'image/webp'],
			[avifHeader(512, 512, [[8192, 8192]]), 'image/avif'],
		] as const) {
			const [code, message] = refusal(textured([bytes], mimeType));
			expect(code).toBe('E1416');
			expect(message).toContain('larger than the 4096 a side that it may have');
		}
	});

	test("images within a texture's size still stop at the file's cap on decoded pixels", () => {
		// Each claims 4,096 x 4,096 pixels, 64 MiB to decode: 17 of them pass 1 GiB.
		expect(() =>
			parse(textured(Array.from({ length: 16 }, () => pngHeader(4096, 4096)))),
		).not.toThrow();
		const [code, message] = refusal(
			textured(Array.from({ length: 17 }, () => pngHeader(4096, 4096))),
		);
		expect(code).toBe('E1416');
		expect(message).toContain("image 16's pixels would bring what the file decodes to 1,088 MiB");
	});

	test('a page may raise the cap on decoded pixels for a scene of large textures', () => {
		// Twenty images of 64 MiB decode to 1,280 MiB. The default cap refuses the seventeenth.
		const file = textured(Array.from({ length: 20 }, () => pngHeader(4096, 4096)));
		expect(() => parse(file)).toThrow('1,088 MiB');
		const data = parseGltf(
			readContainer(file, URL_OF),
			new Map(),
			URL_OF,
			{},
			[],
			fileLimitsWithCap(2048),
		);
		expect(data.textures).toHaveLength(20);
	});
});

describe('extensions that are not objects', () => {
	/** A triangle with one material that holds `material`, and one texture for its maps. */
	function withMaterial(material: GltfJson): GltfBuilder {
		const b = new GltfBuilder();
		const positions = b.positions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
		b.json.images = [{ bufferView: b.view(pngHeader(1, 1)), mimeType: 'image/png' }];
		b.json.textures = [{ source: 0 }];
		b.node({
			mesh: b.mesh([{ attributes: { POSITION: positions }, material: b.material(material) }]),
		});
		return b;
	}

	const MATERIAL_EXTENSIONS = READ_EXTENSIONS.filter((name) => name.startsWith('KHR_materials_'));

	for (const name of MATERIAL_EXTENSIONS)
		test(`a material's ${name} that is a number, text or a list is E1416, and null reads as missing`, () => {
			for (const value of [5, 'text', []]) {
				const [code, message] = refusal(withMaterial({ extensions: { [name]: value } }).glb());
				expect(code).toBe('E1416');
				expect(message).toBe(`material 0's ${name} is not an object`);
			}
			const plain = parse(withMaterial({}).glb());
			const data = parse(withMaterial({ extensions: { [name]: null } }).glb());
			expect(data.materials).toEqual(plain.materials);
			expect(data.notes).toContain(`material 0's ${name}, which is null`);
		});

	test("a material's extensions that are null read as none, with one note", () => {
		const data = parse(withMaterial({ extensions: null }).glb());
		expect(data.materials).toEqual(parse(withMaterial({}).glb()).materials);
		expect(data.notes).toEqual(["material 0's extensions, which is null"]);
		expect(refusal(withMaterial({ extensions: 5 }).glb())).toEqual([
			'E1416',
			"material 0's extensions is not an object",
		]);
	});

	test("a texture info's and a texture's null extensions read as missing, and other values are E1416", () => {
		const transform = (value: unknown) =>
			withMaterial({
				pbrMetallicRoughness: {
					baseColorTexture: { index: 0, extensions: { KHR_texture_transform: value } },
				},
			}).glb();
		expect(parse(transform(null)).notes).toContain(
			"material 0's baseColorTexture's KHR_texture_transform, which is null",
		);
		expect(refusal(transform(5))).toEqual([
			'E1416',
			"material 0's baseColorTexture's KHR_texture_transform is not an object",
		]);
		const image = (value: unknown) => {
			const b = withMaterial({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } });
			b.json.textures[0].extensions = { EXT_texture_webp: value };
			return b.glb();
		};
		expect(parse(image(null)).notes).toContain("texture 0's EXT_texture_webp, which is null");
		expect(refusal(image('text'))).toEqual([
			'E1416',
			"texture 0's EXT_texture_webp is not an object",
		]);
	});

	test("a node's, a primitive's, an animation's and the file's null extensions read as missing, and other values are E1416", () => {
		const cases: [(b: GltfBuilder, value: unknown) => void, string, () => GltfBuilder][] = [
			[
				(b, value) => {
					b.json.nodes[0].extensions = { KHR_lights_punctual: value };
				},
				"node 0's KHR_lights_punctual",
				() => withMaterial({}),
			],
			[
				(b, value) => {
					b.json.meshes[0].primitives[0].extensions = { NULL3D_mesh_bvh: value };
				},
				"mesh 0's primitive 0's NULL3D_mesh_bvh",
				() => withMaterial({}),
			],
			[
				(b, value) => {
					b.json.extensions = { KHR_lights_punctual: value };
				},
				"the file's KHR_lights_punctual",
				() => withMaterial({}),
			],
			[
				(b, value) => {
					b.json.animations[0].channels[0].target.extensions = { KHR_animation_pointer: value };
				},
				"animation 0's channel 0's target's KHR_animation_pointer",
				armBuilder,
			],
		];
		for (const [change, what, make] of cases) {
			const missing = make();
			change(missing, null);
			expect(parse(missing.glb()).notes).toContain(`${what}, which is null`);
			const wrong = make();
			change(wrong, 5);
			expect(refusal(wrong.glb())).toEqual(['E1416', `${what} is not an object`]);
		}
	});

	test('a Needle light map whose index is not below its count of entries is left out, with a note', () => {
		const b = withMaterial({});
		b.json.extensions = {
			NEEDLE_lightmaps: {
				textures: [
					{ pointer: '/textures/0', type: 0, index: 0 },
					{ pointer: '/textures/0', type: 0, index: 2 },
				],
			},
		};
		const data = parse(b.glb());
		expect(data.lightMaps).toEqual([0]);
		expect(data.notes).toEqual(["NEEDLE_lightmaps entry 1's index 2, past its 2 entries"]);
	});
});
