// The load-budget command: the scene file, the texture uses that the engine makes from a model,
// what each texture takes on each GPU path, the pipeline keys of each pass, the placed triangles
// and draws, and the load limits. The texture uses are checked against the engine's own glTF
// reader, and the key tables against the engine's generated tables.
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
	spyOn,
} from 'bun:test';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Document, NodeIO, type Primitive } from '@gltf-transform/core';
import {
	EXTMeshGPUInstancing,
	EXTMeshoptCompression,
	KHRDracoMeshCompression,
	KHRTextureBasisu,
} from '@gltf-transform/extensions';
import { DEFAULT_LIGHT_MAP_PADDING, lightMapMemory, readLightMap } from '@null3d/baked-light/stats';
import { SHARED_SETTINGS } from '@null3d/engine/quality-presets';
import { ktx2Format, readKtx2Header, textureBytes } from '@null3d/engine/texture-memory';
import { writeMeshoptCopies } from '../../../../tests/lib/meshopt-names.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import * as gpu from '../../../engine/src/generated/gpu.ts';
import { parseGltf, readContainer } from '../../../engine/src/scene/gltf-parse.ts';
import { UsageError } from '../args.js';
import { run as assets } from '../assets.js';
import { encodePng } from '../png.js';
import {
	type BudgetReport,
	budgetLines,
	ENGINE_BASE_BYTES,
	HELP,
	lightMapTexture,
	occlusionRule,
	parseBudgetArgs,
	prepassCauses,
	prepassRuleLines,
	sceneBudget,
	sceneOf,
	textureOf,
	textureUsesOf,
	UNCOUNTED_ALLOWANCE_BYTES,
} from './budget.js';
import { budgetOf, GPU_PATHS } from './budget-file.js';
import { encodePixels } from './encoder.js';
import { lodOf } from './lod-extension.js';
import { glTFIO } from './pipeline.js';
import {
	CARDS_FORMAT_BIT,
	drawsOf,
	MORPH_FORMAT_BIT,
	PERMUTATION_BITS,
	pipelineKeysOf,
	STATE_BITS,
	VERTEX_ATTRIBUTES,
	VERTEX_TYPES,
	vertexFormatOf,
} from './shaders.js';

// Each run encodes KTX2 files, which takes seconds on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const log = spyOn(console, 'log').mockImplementation(() => {});
afterEach(() => log.mockClear());

const scratch = mkdtempSync(join(tmpdir(), 'null3d-load-budget-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
});

/** An opaque image of one color. */
function plainPixels(width: number, height: number) {
	const data = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) data.set([200, 150, 100, 255], i * 4);
	return { width, height, data };
}

/** The message of the UsageError that reading `json` as a scene file throws. */
function mistake(json: unknown) {
	try {
		sceneOf(json, 'scene.json');
	} catch (error) {
		expect(error).toBeInstanceOf(UsageError);
		return (error as Error).message;
	}
	throw new Error('the scene was read');
}

describe('the arguments and the scene file', () => {
	it('takes one scene file, and .json files for the options', () => {
		expect(parseBudgetArgs(['scene.json', '--report', 'out.json']).report).toMatch(/out\.json$/);
		expect(() => parseBudgetArgs([])).toThrow('it takes one scene file, not 0 arguments');
		expect(() => parseBudgetArgs(['scene.txt'])).toThrow('must be a .json file');
		expect(() => parseBudgetArgs(['scene.json', '--budget', 'b.txt'])).toThrow(
			'its --budget must be a .json file',
		);
		expect(parseBudgetArgs(['--help']).help).toBe(true);
		expect(parseBudgetArgs(['scene.json', '--preset', 'high']).preset).toBe('high');
		expect(() => parseBudgetArgs(['scene.json', '--preset', 'max'])).toThrow(
			'its --preset takes low, medium, high, ultra, not "max"',
		);
	});

	it('reads the defaults of a model, and gives a made texture its own class', () => {
		const scene = sceneOf(
			{ models: [{ file: 'a.glb' }], generated: [{ name: 'tiles', bytes: 10 }] },
			'scene.json',
		);
		expect(scene).toEqual({
			preset: 'medium',
			probeGrid: false,
			sunShadows: false,
			shadowLights: false,
			post: [],
			models: [
				{
					file: 'a.glb',
					placements: 1,
					firstView: false,
					castShadows: false,
					receiveShadows: false,
					materials: 'file',
					fileMaterials: [],
				},
			],
			lightMaps: [],
			generated: [{ name: 'tiles', bytes: 10, firstView: false, class: 'generated' }],
		});
	});

	it('names an unknown key, and a value of the wrong kind', () => {
		expect(mistake({ model: [] })).toContain('the file has "model", which is not one of its keys');
		expect(mistake({ models: [{ file: 'a.glb', copies: 2 }] })).toContain('models[0] has "copies"');
		expect(mistake({ models: [{ file: 'a.glb', placements: -1 }] })).toContain(
			'models[0].placements takes a whole number from 0, not -1',
		);
		expect(mistake({ models: [{ file: 'a.glb', firstView: 'yes' }] })).toContain(
			'models[0].firstView takes true or false',
		);
		expect(mistake({ probeGrid: 1 })).toContain('probeGrid takes true or false');
		expect(mistake({ lightMaps: {} })).toContain('lightMaps takes a list');
		expect(mistake({ models: [{ file: 'a.glb', fileMaterials: 'trim' }] })).toContain(
			'models[0].fileMaterials takes a list',
		);
		expect(mistake({ models: [{ file: 'a.glb', materials: 'baked' }] })).toContain(
			'models[0].materials takes "file", or "light-mapped", or "unlit", not "baked"',
		);
		expect(mistake({ memoryMaximumMiB: 1280 })).toContain('the file has "memoryMaximumMiB"');
		expect(mistake({ depthPrepass: true })).toContain('the file has "depthPrepass"');
		expect(mistake({ preset: 'max' })).toContain(
			'preset takes "low", or "medium", or "high", or "ultra", not "max"',
		);
		expect(mistake({ post: ['bloom'] })).toContain('post[0] takes "ao", or "ssr", not "bloom"');
		expect(mistake({ sunShadows: true, shadowLights: false })).toContain(
			'sunShadows is true, so a light casts shadows, and shadowLights cannot be false',
		);
	});

	it("takes the sun's shadows as a shadow light, and each effect once", () => {
		const scene = sceneOf({ preset: 'high', sunShadows: true, post: ['ssr', 'ao', 'ssr'] }, 's');
		expect([scene.preset, scene.sunShadows, scene.shadowLights, scene.post]).toEqual([
			'high',
			true,
			true,
			['ssr', 'ao'],
		]);
	});
});

describe("the depth prepass, from the engine's preset table", () => {
	const facts = { probeGrid: true, sunShadows: false, post: [] as ('ao' | 'ssr')[] };

	it('draws one on WebGL2 on every preset, for its own sake', () => {
		for (const preset of ['low', 'medium', 'high', 'ultra'] as const)
			expect(prepassCauses(facts, preset, 'webgl2')[0]).toBe("the preset's own prepass");
	});

	it("draws one on WebGPU only for an effect that reads the prepass's depth", () => {
		expect(prepassCauses(facts, 'high', 'webgpu')).toEqual([]);
		expect(prepassCauses({ ...facts, sunShadows: true }, 'medium', 'webgpu')).toEqual([]);
		expect(prepassCauses({ ...facts, sunShadows: true }, 'high', 'webgpu')).toEqual([
			'contact shadows',
		]);
		expect(prepassCauses({ ...facts, probeGrid: false }, 'ultra', 'webgpu')).toEqual([
			'bounce light',
		]);
		expect(prepassCauses({ ...facts, post: ['ao'] }, 'medium', 'webgpu')).toEqual([]);
		expect(prepassCauses({ ...facts, post: ['ao', 'ssr'] }, 'high', 'webgpu')).toEqual([
			'ambient occlusion',
			'screen-space reflections',
		]);
		expect(prepassCauses({ ...facts, post: ['ssr'] }, 'low', 'webgpu')).toEqual([]);
		expect(prepassCauses({ ...facts, post: ['ssr'] }, 'medium', 'webgpu')).toEqual([
			'screen-space reflections',
		]);
	});

	it('lists the rules in the help and in the docs', () => {
		const lines = prepassRuleLines();
		expect(lines).toEqual([
			'WebGPU   High, Ultra, with "ao" in post (ambient occlusion)',
			'         High, Ultra, with sunShadows (contact shadows)',
			'         High, Ultra, without probeGrid (bounce light)',
			'         Medium, High, Ultra, with "ssr" in post (screen-space reflections)',
			"WebGL2   every preset (the preset's own prepass)",
		]);
		const occlusion =
			"On desktops and laptops, WebGPU also runs occlusion culling on High and Ultra. It draws the occluders' depth with the keys of the depth template's prepass, in pipelines of its own.";
		expect(occlusionRule()).toBe(occlusion);
		const docs = readFileSync(new URL('../../../../docs/cli/null3d.md', import.meta.url), 'utf8');
		for (const line of lines) {
			expect(HELP).toContain(line);
			expect(docs).toContain(line);
		}
		expect(HELP.replace(/\s+/g, ' ')).toContain(occlusion);
		expect(docs).toContain(occlusion);
	});
});

describe('the texture uses of a file', () => {
	/** A file of four materials whose slots share, split and skip textures as the engine does. */
	const json = {
		asset: { version: '2.0' },
		extensionsUsed: [
			'KHR_texture_basisu',
			'KHR_materials_clearcoat',
			'KHR_materials_specular',
			'KHR_texture_transform',
		],
		images: [{ uri: 'a.png' }, { uri: 'b.ktx2' }, { uri: 'c.png' }, { uri: 'd.png' }],
		samplers: [{ minFilter: 9729 }, { magFilter: 9728, wrapS: 33071, wrapT: 33648 }],
		textures: [
			{ source: 0 },
			{ source: 2, extensions: { KHR_texture_basisu: { source: 1 } } },
			{ source: 0, sampler: 0 },
			{ source: 3, sampler: 1 },
		],
		materials: [
			{
				// One texture as color and as data makes two uses; one as both kinds of data, one.
				pbrMetallicRoughness: {
					baseColorTexture: { index: 0 },
					metallicRoughnessTexture: { index: 0 },
				},
				occlusionTexture: { index: 0 },
				normalTexture: { index: 1 },
			},
			{
				// A sampler without mip filtering, and the second texture coordinates.
				pbrMetallicRoughness: { baseColorTexture: { index: 2 } },
				emissiveTexture: {
					index: 3,
					extensions: { KHR_texture_transform: { texCoord: 1 } },
				},
			},
			{
				// A layered material takes no specular map, and keeps the first of a pair of two.
				extensions: {
					KHR_materials_clearcoat: {
						clearcoatFactor: 1,
						clearcoatTexture: { index: 3 },
						clearcoatRoughnessTexture: { index: 2 },
					},
					KHR_materials_specular: { specularTexture: { index: 0 } },
				},
			},
			{ extensions: { KHR_materials_specular: { specularColorTexture: { index: 3 } } } },
		],
	};

	it("gives the engine's uses, in the engine's order", () => {
		const container = readContainer(
			new TextEncoder().encode(JSON.stringify(json)),
			'file:///a.gltf',
		);
		const engine = parseGltf(container, new Map(), 'file:///a.gltf');
		const errors: string[] = [];
		const uses = textureUsesOf(json, errors);
		expect(errors).toEqual([]);
		expect(uses).toEqual(engine.textures.map((use) => ({ ...use, wrap: [...use.wrap] })));
		expect(uses.map((use) => [use.image, use.colorSpace, use.uvSet, use.mipmaps])).toEqual([
			[0, 'srgb', 0, true],
			[0, 'linear', 0, true],
			[1, 'linear', 0, true],
			[0, 'srgb', 0, false],
			[3, 'srgb', 1, true],
			[3, 'linear', 0, true],
			[3, 'srgb', 0, true],
		]);
	});

	it('names a texture without an image, and coordinates past the second set', () => {
		const errors: string[] = [];
		textureUsesOf(
			{
				images: [{ uri: 'a.png' }],
				textures: [{}, { source: 0 }],
				materials: [
					{ normalTexture: { index: 0 } },
					{ emissiveTexture: { index: 1, texCoord: 2 } },
				],
			},
			errors,
		);
		expect(errors).toEqual([
			'texture 0 has no image',
			"material 1's emissiveTexture reads texture coordinates 2, past sets 0 and 1",
		]);
	});
});

describe('the bytes of a texture on each GPU path', () => {
	let uastc: Uint8Array;
	let etc1s: Uint8Array;
	beforeAll(async () => {
		uastc = await encodePixels(plainPixels(64, 32), 'color', 'uastc');
		etc1s = await encodePixels(plainPixels(64, 32), 'color', 'etc1s');
	});

	it('makes an image RGBA8 with the full chain, and keeps its decoded top level on a phone', () => {
		const made = textureOf(encodePng(plainPixels(8, 4)), true);
		// 8 x 4, 4 x 2, 2 x 1 and 1 x 1 texels of four bytes.
		const chain = (32 + 8 + 2 + 1) * 4;
		expect(made.levels).toBe(4);
		expect(made.gpuBytes).toEqual({ bc7: chain, astc: chain, etc2: chain, rgba8: chain });
		expect(made.copyBytes).toEqual({ bc7: 0, astc: 32 * 4, etc2: 32 * 4, rgba8: 0 });
		// The decoded image waits outside engine memory.
		expect(made.engineBytes).toEqual({ bc7: 0, astc: 0, etc2: 0, rgba8: 0 });
		expect(textureOf(encodePng(plainPixels(8, 4)), false).gpuBytes.bc7).toBe(32 * 4);
	});

	it("keeps a KTX2 file's own levels in each path's format, and copies every level on a phone", () => {
		const header = readKtx2Header(uastc, Number.MAX_SAFE_INTEGER);
		expect(header.levels).toBe(7);
		const made = textureOf(uastc, true);
		expect([made.formats.bc7, made.formats.astc, made.formats.rgba8]).toEqual([
			'bc7-rgba-unorm',
			'astc-4x4-unorm',
			'rgba8unorm',
		]);
		// 16 x 8 blocks, then 8 x 4, 4 x 2, 2 x 1, 1 x 1 and two more levels of one block each.
		const blocks = 128 + 32 + 8 + 2 + 1 + 1 + 1;
		expect(made.gpuBytes.bc7).toBe(blocks * 16);
		expect(made.gpuBytes.astc).toBe(blocks * 16);
		expect(made.copyBytes).toEqual({
			bc7: 0,
			astc: blocks * 16,
			etc2: made.gpuBytes.etc2,
			rgba8: 0,
		});
		// The transcoded levels wait in engine memory on every path.
		expect(made.engineBytes).toEqual(made.gpuBytes);
		expect(textureOf(uastc, false).gpuBytes.astc).toBe(128 * 16);
		for (const path of Object.keys(GPU_PATHS) as (keyof typeof GPU_PATHS)[])
			expect(made.gpuBytes[path]).toBe(
				textureBytes(ktx2Format(GPU_PATHS[path].families, header), 64, 32, 1, 7),
			);
	});

	it('makes ETC1S without alpha 4-bit ETC2 on a phone and BC7 on a desktop', () => {
		const made = textureOf(etc1s, true);
		expect(made.formats.astc).toBe('etc2-rgb8unorm');
		expect(made.formats.bc7).toBe('bc7-rgba-unorm');
		expect(made.gpuBytes.bc7).toBe(made.gpuBytes.astc * 2);
	});

	it('makes a light map one texture of two levels, the direction at the second', () => {
		const made = lightMapTexture({ format: 'rgb8', width: 8, height: 4 }, true);
		expect([made.levels, made.formats.astc]).toEqual([2, 'rgba8unorm']);
		expect(made.gpuBytes.bc7).toBe((32 + 8) * 4);
		expect(made.copyBytes.astc).toBe((32 + 8) * 4);
		expect(made.engineBytes).toEqual(made.gpuBytes);
		expect(
			lightMapTexture({ format: 'rgba16float', width: 8, height: 4 }, false).gpuBytes.bc7,
		).toBe(32 * 8);
		expect(lightMapTexture({ format: 'rgb8', width: 1, height: 1 }, true).gpuBytes.bc7).toBe(8);
	});

	it("takes the shared memory figure's bytes, for both encodings, with and without a direction, at one texel too", () => {
		for (const format of ['rgb8', 'rgba16float'] as const)
			for (const direction of [false, true])
				for (const [width, height] of [
					[8, 4],
					[1, 1],
					[5, 3],
				] as const) {
					const made = lightMapTexture({ format, width, height }, direction);
					const memory = lightMapMemory({
						width,
						height,
						encoding: format,
						direction,
						padding: 0,
					});
					expect([made.gpuBytes.bc7, made.engineBytes.bc7]).toEqual([
						memory.gpuBytes,
						memory.engineBytes,
					]);
					expect([made.copyBytes.astc, made.copyBytes.bc7]).toEqual([memory.engineBytes, 0]);
				}
	});
});

describe('the pipeline keys of a draw', () => {
	it("keeps each table the engine's", () => {
		const permutations = Object.entries(PERMUTATION_BITS).map(([name, bit]) => [
			name,
			(gpu as Record<string, unknown>)[`PERMUTATION_${name}`] === bit,
		]);
		expect(permutations.filter(([, same]) => !same)).toEqual([]);
		const states = Object.entries(STATE_BITS).map(([name, bit]) => [
			name,
			(gpu as Record<string, unknown>)[`STATE_${name}`] === bit,
		]);
		expect(states.filter(([, same]) => !same)).toEqual([]);
		const own: unknown[] = VERTEX_ATTRIBUTES.map(([, bit, shift, types]) => [bit, shift, types]);
		expect(own).toEqual(gpu.VERTEX_ATTRIBUTES.map(([bit, , shift, types]) => [bit, shift, types]));
		expect(gpu.VERTEX_ATTRIBUTES.at(-1)?.[0]).toBe(MORPH_FORMAT_BIT);
		expect(gpu.VERTEX_CARDS).toBe(CARDS_FORMAT_BIT);
		expect(VERTEX_TYPES).toEqual({
			5126: { fraction: gpu.VERTEX_TYPE_F32, whole: gpu.VERTEX_TYPE_F32 },
			5121: { fraction: gpu.VERTEX_TYPE_UNORM8, whole: gpu.VERTEX_TYPE_UINT8 },
			5120: { fraction: gpu.VERTEX_TYPE_SNORM8, whole: gpu.VERTEX_TYPE_SINT8 },
			5123: { fraction: gpu.VERTEX_TYPE_UNORM16, whole: gpu.VERTEX_TYPE_UINT16 },
			5122: { fraction: gpu.VERTEX_TYPE_SNORM16, whole: gpu.VERTEX_TYPE_SINT16 },
		});
	});

	/** A document of one triangle per material, with float or quantized attributes. */
	function scene(
		materials: {
			blend?: boolean;
			doubleSided?: boolean;
			mask?: boolean;
			map?: boolean;
			quantized?: boolean;
			uv?: boolean;
		}[],
	) {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const root = doc.createScene();
		const image = doc
			.createTexture()
			.setImage(encodePng(plainPixels(4, 4)))
			.setMimeType('image/png');
		for (const options of materials) {
			const material = doc
				.createMaterial()
				.setAlphaMode(options.blend ? 'BLEND' : options.mask ? 'MASK' : 'OPAQUE')
				.setDoubleSided(options.doubleSided ?? false);
			if (options.map) material.setBaseColorTexture(image);
			const accessor = (array: ArrayLike<number>, type: 'VEC2' | 'VEC3', kind: string) => {
				const made = doc.createAccessor().setType(type).setBuffer(buffer);
				if (!options.quantized) return made.setArray(Float32Array.from(array));
				if (kind === 'position') return made.setArray(Uint16Array.from(array));
				if (kind === 'normal')
					return made.setArray(Int8Array.from(array, (v) => v * 127)).setNormalized(true);
				return made.setArray(Uint16Array.from(array, (v) => v * 65535)).setNormalized(true);
			};
			const prim: Primitive = doc
				.createPrimitive()
				.setAttribute('POSITION', accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', 'position'))
				.setAttribute('NORMAL', accessor([0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3', 'normal'))
				.setMaterial(material);
			if (options.uv !== false)
				prim.setAttribute('TEXCOORD_0', accessor([0, 0, 1, 0, 0, 1], 'VEC2', 'uv'));
			root.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
		}
		return drawsOf(doc, { lodOf });
	}

	it("gives the vertex format with each attribute's number type", () => {
		const [float, quantized] = scene([{}, { quantized: true }]);
		// UV0, then a 16-bit whole-number position, an 8-bit signed fraction normal, and
		// 16-bit fraction texture coordinates: formats that the engine's pipeline list prints.
		expect(vertexFormatOf((float as { prim: Primitive }).prim)).toBe(1);
		expect(vertexFormatOf((quantized as { prim: Primitive }).prim)).toBe(13761);
	});

	it('keys the main pass by template, bits, state and format', () => {
		const [plain, both, blended, masked, mapped] = scene([
			{ quantized: true },
			{ doubleSided: true, uv: false, quantized: true },
			{ blend: true, doubleSided: true },
			{ mask: true, map: true },
			{ map: true },
		]).map((draw) => pipelineKeysOf(draw));
		expect(plain?.main).toEqual(['instanced_lit 0x00000000 0x00000000 13761']);
		expect(both?.main).toEqual(['instanced_lit 0x00000000 0x00000001 1472']);
		// A blended two-sided material draws its back faces, then its front faces.
		expect(blended?.main).toEqual([
			'instanced_lit 0x00000000 0x0000002c 1',
			'instanced_lit 0x00000000 0x00000028 1',
		]);
		expect(masked?.main).toEqual(['instanced_standard_maps 0x00000010 0x00000200 1']);
		expect(mapped?.main).toEqual(['instanced_standard_maps 0x00000000 0x00000000 1']);
	});

	it('keys a lit draw with the grid as the lit template, with shadows and a light map', () => {
		const [plain] = scene([{}]);
		const draw = plain as Parameters<typeof pipelineKeysOf>[0];
		// The grid samples in the lit build, so it names no template of its own.
		expect(pipelineKeysOf(draw, { receiveShadows: true }).main).toEqual([
			'instanced_lit 0x00000020 0x00000000 1',
		]);
		expect(pipelineKeysOf(draw, { materials: 'light-mapped' }).main).toEqual([
			'instanced_standard_maps 0x00000000 0x00000000 1',
		]);
	});

	it("keys the page's own materials by the engine's defaults", () => {
		const [blended, masked] = scene([
			{ blend: true, doubleSided: true, map: true },
			{ mask: true, map: true, doubleSided: true },
		]) as Parameters<typeof pipelineKeysOf>[0][];
		// A standard material that the page builds writes depth where it blends.
		expect(pipelineKeysOf(blended!, { materials: 'light-mapped' }).main).toEqual([
			'instanced_standard_maps 0x00000000 0x00000024 1',
			'instanced_standard_maps 0x00000000 0x00000020 1',
		]);
		// A plain unlit material is opaque and one-sided, with the base color map.
		expect(pipelineKeysOf(masked!, { materials: 'unlit' }).main).toEqual([
			'instanced_unlit_map 0x00000000 0x00000000 1',
		]);
	});

	it("keys a caster by its faces and a masked caster by its cut-out template, as the game's venue builds them", () => {
		const [plain, both, masked] = scene([
			{ quantized: true },
			{ doubleSided: true },
			{ mask: true, map: true },
		]).map((draw) => pipelineKeysOf(draw));
		expect(plain?.shadow).toEqual(['shadow_depth 0x00004000 0x00000004 13761']);
		expect(both?.shadow).toEqual(['shadow_depth 0x00000000 0x00000001 1']);
		expect(masked?.shadow).toEqual(['shadow_cutout_map 0x00004010 0x00000004 1']);
	});

	it("shades a draw after WebGL2's prepass where its depth equals, and draws its prepass with its own build", () => {
		const [plain, both, blended, masked] = scene([
			{},
			{ doubleSided: true },
			{ blend: true },
			{ mask: true },
		]).map((draw) => pipelineKeysOf(draw, { prepass: 'own-vertex-shader' }));
		// Depth equal and no depth write; the prepass bit on the draw's own template.
		expect(plain?.main).toEqual(['instanced_lit 0x00000000 0x00000088 1']);
		expect(plain?.prepass).toEqual(['instanced_lit 0x00001000 0x00000100 1']);
		expect(both?.main).toEqual(['instanced_lit 0x00000000 0x00000089 1']);
		expect(both?.prepass).toEqual(['instanced_lit 0x00001000 0x00000101 1']);
		// A draw that the prepass leaves out keeps its own state.
		expect(blended?.main).toEqual(['instanced_lit 0x00000000 0x00000028 1']);
		expect(blended?.prepass).toEqual([]);
		expect(masked?.main).toEqual(['instanced_lit 0x00000010 0x00000200 1']);
		expect(masked?.prepass).toEqual([]);
	});

	it("draws WebGPU's prepass with the depth template, and the draw after it where its depth equals", () => {
		const [plain, both, blended, masked] = scene([
			{},
			{ doubleSided: true },
			{ blend: true },
			{ mask: true },
		]).map((draw) => pipelineKeysOf(draw, { prepass: 'depth-template' }));
		expect(plain?.main).toEqual(['instanced_lit 0x00000000 0x00000088 1']);
		expect(plain?.prepass).toEqual(['shadow_depth 0x00001000 0x00000100 1']);
		expect(both?.main).toEqual(['instanced_lit 0x00000000 0x00000089 1']);
		expect(both?.prepass).toEqual(['shadow_depth 0x00001000 0x00000101 1']);
		expect(blended?.main).toEqual(['instanced_lit 0x00000000 0x00000028 1']);
		expect(blended?.prepass).toEqual([]);
		expect(masked?.main).toEqual(['instanced_lit 0x00000010 0x00000200 1']);
		expect(masked?.prepass).toEqual([]);
	});

	it("keys the depth template's prepass of an opaque draw where no prepass draws, and leaves the main pass as it is", () => {
		const [plain] = scene([{}]).map((draw) => pipelineKeysOf(draw));
		expect(plain?.main).toEqual(['instanced_lit 0x00000000 0x00000000 1']);
		expect(plain?.prepass).toEqual(['shadow_depth 0x00001000 0x00000100 1']);
	});

	it("writes the bounce light's surface term in either prepass", () => {
		const [draw] = scene([{}]) as Parameters<typeof pipelineKeysOf>[0][];
		for (const prepass of ['depth-template', 'own-vertex-shader'] as const)
			expect(pipelineKeysOf(draw!, { prepass, surfaceMask: true }).prepass[0]).toMatch(
				/ 0x00001000 0x00000000 1$/,
			);
	});

	it("keys occlusion culling's occluders with the depth template, writing depth alone", () => {
		const [plain, both, blended, masked] = scene([
			{},
			{ doubleSided: true },
			{ blend: true },
			{ mask: true },
		]) as Parameters<typeof pipelineKeysOf>[0][];
		// The same key as WebGPU's prepass, in a pass of depth alone, whichever prepass draws and
		// whether or not it writes the bounce light's surface term.
		for (const options of [
			{},
			{ prepass: 'depth-template', surfaceMask: true },
			{ prepass: 'own-vertex-shader' },
		] as const) {
			expect(pipelineKeysOf(plain!, options).occluders).toEqual([
				'shadow_depth 0x00001000 0x00000100 1',
			]);
			expect(pipelineKeysOf(both!, options).occluders).toEqual([
				'shadow_depth 0x00001000 0x00000101 1',
			]);
		}
		// A draw that hides nothing, as one that blends or cuts holes, draws no occluder.
		expect(pipelineKeysOf(blended!).occluders).toEqual([]);
		expect(pipelineKeysOf(masked!).occluders).toEqual([]);
	});
});

describe('a scene', () => {
	let folder: string;
	let ktx2: Uint8Array;

	/**
	 * A model of one triangle with a base color map: `image` names an image file beside the model,
	 * or the model holds a PNG. An instancing node draws the triangle `instances` times.
	 */
	async function writeModel(
		path: string,
		{ image, instances, lods }: { image?: string; instances?: number; lods?: boolean },
	) {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const texture = doc.createTexture();
		if (image) {
			doc.createExtension(KHRTextureBasisu).setRequired(true);
			texture.setURI(image).setMimeType('image/ktx2').setImage(ktx2);
		} else texture.setImage(encodePng(plainPixels(8, 4))).setMimeType('image/png');
		const material = doc
			.createMaterial(basename(path).replace(/\..*/, ''))
			.setBaseColorTexture(texture);
		const prim = doc
			.createPrimitive()
			.setAttribute(
				'POSITION',
				doc
					.createAccessor()
					.setType('VEC3')
					.setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
					.setBuffer(buffer),
			)
			.setAttribute(
				'TEXCOORD_0',
				doc
					.createAccessor()
					.setType('VEC2')
					.setArray(new Float32Array([0, 0, 1, 0, 0, 1]))
					.setBuffer(buffer),
			)
			.setMaterial(material);
		const node = doc.createNode().setMesh(doc.createMesh().addPrimitive(prim));
		if (instances) {
			const extension = doc.createExtension(EXTMeshGPUInstancing);
			node.setExtension(
				'EXT_mesh_gpu_instancing',
				extension.createInstancedMesh().setAttribute(
					'TRANSLATION',
					doc
						.createAccessor()
						.setType('VEC3')
						.setArray(new Float32Array(instances * 3))
						.setBuffer(buffer),
				),
			);
		}
		// A mesh that no node places, as a file's lower levels of detail are.
		if (lods) doc.createMesh().addPrimitive(prim.clone()).addPrimitive(prim.clone());
		doc.createScene().addChild(node);
		const io = new NodeIO().registerExtensions([KHRTextureBasisu, EXTMeshGPUInstancing]);
		const at = join(folder, path);
		mkdirSync(join(at, '..'), { recursive: true });
		if (at.endsWith('.gltf')) await io.write(at, doc);
		else writeFileSync(at, await io.writeBinary(doc));
	}

	beforeAll(async () => {
		folder = join(scratch, 'venue');
		mkdirSync(join(folder, 'shared'), { recursive: true });
		ktx2 = await encodePixels(plainPixels(16, 16), 'color', 'uastc');
		// The room and the lamp name one KTX2 file; the lamp holds its own PNG.
		await writeModel('room/room.gltf', { image: '../shared/wood.ktx2', lods: true });
		await writeModel('props/lamp.gltf', { image: '../shared/wood.ktx2' });
		await writeModel('props/cup.glb', { instances: 3 });
		writeFileSync(join(folder, 'shared/wood.ktx2'), ktx2);
		mkdirSync(join(folder, 'light'), { recursive: true });
		writeFileSync(
			join(folder, 'light/room-lm.json'),
			JSON.stringify({
				format: 'null3d.baked-light',
				version: 2,
				kind: 'light-map',
				encoding: 'rgb8',
				width: 8,
				height: 4,
				radianceFile: 'room-lm.bin',
				directionFile: 'room-dir.bin',
			}),
		);
		writeFileSync(join(folder, 'light/room-lm.bin'), new Uint8Array(8 * 4 * 3));
		writeFileSync(join(folder, 'light/room-dir.bin'), new Uint8Array(8 * 4 * 3));
		writeFileSync(
			join(folder, 'scene.json'),
			JSON.stringify({
				shadowLights: true,
				models: [
					{ file: 'room/room.gltf', firstView: true, castShadows: true, receiveShadows: true },
					{ file: 'props/lamp.gltf', placements: 4 },
					{ file: 'props/cup.glb', placements: 2, class: 'hero' },
				],
				lightMaps: [{ file: 'light/room-lm.json', firstView: true }],
				generated: [{ name: 'felt pattern', bytes: 1000, firstView: true }],
			}),
		);
		writeFileSync(
			join(folder, 'budget.json'),
			JSON.stringify({
				classes: [
					{
						name: 'room',
						models: ['room/**', 'shared/**', 'light/**'],
						load: { firstView: { draws: 1 } },
					},
					{ name: 'prop', models: 'props/**', load: { scene: { triangles: 3 } } },
				],
				load: { scene: { residentBytes: { bc7: 1 << 20, default: 1 << 30 }, copyBytes: 1 } },
			}),
		);
	});

	const report = async () =>
		sceneBudget(
			join(folder, 'scene.json'),
			sceneOf(JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')), 'scene.json'),
			budgetOf(
				JSON.parse(readFileSync(join(folder, 'budget.json'), 'utf8')),
				join(folder, 'budget.json'),
			),
		);

	it('downloads each file once, under the class of the first model that names it', async () => {
		const result: BudgetReport = await report();
		expect(result.errors).toEqual([]);
		const size = (path: string) => statSync(join(folder, path)).size;
		expect(result.files.map((file) => [file.path, file.class, file.firstView])).toEqual([
			['room/room.gltf', 'room', true],
			['room/room.bin', 'room', true],
			['shared/wood.ktx2', 'room', true],
			['props/lamp.gltf', 'prop', false],
			['props/lamp.bin', 'prop', false],
			['props/cup.glb', 'hero', false],
			['light/room-lm.json', 'room', true],
			['light/room-lm.bin', 'room', true],
			['light/room-dir.bin', 'room', true],
		]);
		const room = result.classes.find((entry) => entry.name === 'room');
		expect(room?.firstView.downloadBytes).toBe(
			[
				'room/room.gltf',
				'room/room.bin',
				'shared/wood.ktx2',
				'light/room-lm.json',
				'light/room-lm.bin',
				'light/room-dir.bin',
			].reduce((sum, path) => sum + size(path), 0),
		);
		expect(result.total.scene.files).toBe(9);
	});

	it('gives a shared file to a first-view model that names it after a later model', async () => {
		const result = await sceneBudget(
			join(folder, 'scene.json'),
			sceneOf(
				{
					models: [
						{ file: 'props/lamp.gltf' },
						{ file: 'room/room.gltf', firstView: true, class: 'room' },
					],
				},
				'scene.json',
			),
			undefined,
		);
		expect(result.files.map((file) => [file.path, file.class, file.firstView])).toEqual([
			['props/lamp.gltf', '(no class)', false],
			['props/lamp.bin', '(no class)', false],
			['shared/wood.ktx2', 'room', true],
			['room/room.gltf', 'room', true],
			['room/room.bin', 'room', true],
		]);
		expect(
			result.textures.map((texture) => [texture.name, texture.class, texture.firstView]),
		).toEqual([['shared/wood.ktx2', 'room', true]]);
		expect(result.total.scene.files).toBe(5);
		expect(result.total.firstView.files).toBe(3);
	});

	it('makes one texture of a file that two models read alike, and counts made textures apart', async () => {
		const result = await report();
		expect(result.textures.map((texture) => [texture.name, texture.class])).toEqual([
			['shared/wood.ktx2', 'room'],
			['props/cup.glb image 0', 'hero'],
			['light/room-lm.json', 'room'],
			['felt pattern', 'generated'],
		]);
		// 16 x 16 UASTC: 4 x 4 blocks, then 2 x 2, 1, 1 and 1, of 16 bytes.
		const wood = (16 + 4 + 1 + 1 + 1) * 16;
		const lightMap = (32 + 8) * 4;
		expect(result.total.firstView.residentBytes.astc).toBe(wood + lightMap + 1000);
		// Without ASTC, opaque UASTC becomes ETC2 of 8 bytes a block.
		expect(result.total.firstView.copyBytes).toEqual({
			bc7: 0,
			astc: wood + lightMap,
			etc2: wood / 2 + lightMap,
			rgba8: 0,
		});
		const cup = (32 + 8 + 2 + 1) * 4;
		expect(result.total.scene.residentBytes.bc7).toBe(wood + lightMap + 1000 + cup);
	});

	it("counts the KTX2 and light map data in engine memory, and an image's copy outside it", async () => {
		const result = await report();
		const wood = result.textures[0]?.gpuBytes;
		const lightMap = (32 + 8) * 4;
		const upload = {
			bc7: Number(wood?.bc7) + lightMap,
			astc: Number(wood?.astc) + lightMap,
			etc2: Number(wood?.etc2) + lightMap,
			rgba8: Number(wood?.rgba8) + lightMap,
		};
		// The cup's PNG and the made texture take no engine memory.
		expect(result.total.scene.engineBytes).toEqual({
			upload,
			copies: { bc7: 0, astc: upload.astc, etc2: upload.etc2, rgba8: 0 },
		});
		// The phone keeps the cup's decoded image as the browser's.
		expect(result.total.scene.copyBytes.astc).toBe(upload.astc + 32 * 4);
	});

	it("counts each model file's mesh data once, and checks the load's engine memory against the preset's maximum", async () => {
		const result = await report();
		// Each file's triangle: three positions of 12 bytes and three coordinates of 8 bytes. The
		// room's lower levels read the same accessors.
		expect(result.files.map((file) => [file.path, file.meshBytes])).toEqual([
			['room/room.gltf', 60],
			['room/room.bin', 0],
			['shared/wood.ktx2', 0],
			['props/lamp.gltf', 60],
			['props/lamp.bin', 0],
			['props/cup.glb', 60],
			['light/room-lm.json', 0],
			['light/room-lm.bin', 0],
			['light/room-dir.bin', 0],
		]);
		expect([result.total.firstView.meshBytes, result.total.scene.meshBytes]).toEqual([60, 180]);
		expect([result.choices.memoryMaximumMiB, result.choices.memoryFrom]).toEqual([
			SHARED_SETTINGS.memoryMaximumMiB.presets[1],
			'preset',
		]);
		const upload = result.total.scene.engineBytes.upload;
		// Each kind of device on each GPU path that it takes, in the order of the paths: a Mac takes
		// the astc path on WebGPU.
		expect(
			result.engineChecks
				.filter((entry) => entry.part === 'scene')
				.map((entry) => [entry.devices, entry.path, entry.value]),
		).toEqual(
			(
				[
					['desktops', 'bc7'],
					['phones', 'astc'],
					['desktops', 'astc'],
					['phones', 'etc2'],
					['desktops', 'rgba8'],
				] as const
			).map(([devices, path]) => [devices, path, upload[path] + 180 + ENGINE_BASE_BYTES]),
		);
		expect(result.engineChecks.every((entry) => entry.pass && entry.supported)).toBe(true);
	});

	it("gives each light map's memory from the shared figure, and the JavaScript heap that its load makes", async () => {
		const result = await report();
		// 8 x 4 texels of 4 bytes, and its direction level of 4 x 2: the levels' buffer, the two
		// padded copies and its direction's own, and the payloads on the heap.
		expect(result.lightMaps).toEqual([
			{
				path: 'light/room-lm.json',
				memory: {
					radianceLevelBytes: 128,
					directionLevelBytes: 32,
					gpuBytes: 160,
					engineBytes: 160,
					hostBytes: 880,
					peakBytes: 1040,
				},
			},
		]);
		const lines = budgetLines(result);
		expect(lines).toContain(
			'light maps: 1 map, 160 bytes of GPU memory and 160 bytes of engine memory, inside the totals above; each load also makes up to 880 bytes of JavaScript heap, the most for one map 880 bytes (light/room-lm.json)',
		);
		expect(lines.join('\n')).toContain(
			"the figures assume a production load without a report, at the load's default padding of 8 texels",
		);
	});

	it("fails a first view whose engine memory passes the page's maximum, and warns of a whole scene", async () => {
		// A light map of 512 x 512 texels with its direction: 1.25 MiB of data on every path.
		const light = join(folder, 'big-light');
		mkdirSync(light, { recursive: true });
		writeFileSync(
			join(light, 'big.json'),
			JSON.stringify({
				format: 'null3d.baked-light',
				version: 2,
				kind: 'light-map',
				encoding: 'rgb8',
				width: 512,
				height: 512,
				radianceFile: 'big.bin',
				directionFile: 'big-dir.bin',
			}),
		);
		writeFileSync(join(light, 'big.bin'), new Uint8Array(512 * 512 * 3));
		writeFileSync(join(light, 'big-dir.bin'), new Uint8Array(512 * 512 * 3));
		const budgetOfMaximum = (
			memoryMaximumMiB: number,
			firstView: boolean,
			gpuPaths?: readonly string[],
		) =>
			sceneBudget(
				join(folder, 'scene.json'),
				sceneOf({ lightMaps: [{ file: 'big-light/big.json', firstView }] }, 'scene.json'),
				budgetOf({ load: { memoryMaximumMiB, gpuPaths } }, join(folder, 'budget.json')),
			);
		const MiB = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
		const load = 1310720 + ENGINE_BASE_BYTES;
		const excess = load - 11 * 2 ** 20;
		const over = await budgetOfMaximum(11, true);
		expect(over.errors).toEqual([]);
		expect(over.engineChecks.filter((entry) => !entry.pass)).toHaveLength(10);
		expect(over.pass).toBe(false);
		const lines = budgetLines(over);
		expect(lines).toContain(
			`engine memory as the scene loads: texture data, meshes and the engine's base of ${MiB(ENGINE_BASE_BYTES)}, against the page's maximum of 11 MiB, from the budget file`,
		);
		const sum = `1.3 MiB + 0.0 MiB + ${MiB(ENGINE_BASE_BYTES)} = ${MiB(load)}`;
		const overBy = `${excess.toLocaleString('en-US')} bytes over`;
		expect(lines).toContain(`  FAIL  first view, desktops and laptops on bc7: ${sum}, ${overBy}`);
		expect(lines).toContain(
			`warning: the whole scene takes ${MiB(load)} of engine memory for desktops and laptops on bc7 if it loads at once, ${excess.toLocaleString('en-US')} bytes past the page's maximum of 11 MiB, where the engine stops with E1109; load it in steps, after the first view's data is on the GPU`,
		);
		// The same light map outside the first view fails on phones and tablets, which keep it as a
		// copy, and warns on other devices, where the scene can load in steps. A Mac takes the astc
		// path and keeps no copies.
		const later = await budgetOfMaximum(11, false);
		expect(later.pass).toBe(false);
		const failing = (result: BudgetReport) =>
			result.engineChecks
				.filter((entry) => !entry.pass)
				.map((entry) => `${entry.devices} ${entry.path}`);
		expect(failing(later)).toEqual([
			'desktops bc7',
			'phones astc',
			'desktops astc',
			'phones etc2',
			'desktops rgba8',
		]);
		expect(later.warnings.filter((line) => line.includes('engine memory'))).toHaveLength(3);
		expect(budgetLines(later)).toContain(
			`  FAIL  whole scene, phones and tablets on astc: ${sum}, ${overBy}`,
		);
		expect(budgetLines(later)).toContain(
			`  over  whole scene, desktops and laptops on astc: ${sum}, ${overBy}`,
		);
		// A GPU path that the budget file leaves out is still reported, and cannot fail the run.
		const phonesLeftOut = await budgetOfMaximum(11, false, ['bc7', 'rgba8']);
		expect(phonesLeftOut.pass).toBe(true);
		expect(failing(phonesLeftOut)).toEqual(failing(later));
		expect(phonesLeftOut.paths.etc2.supported).toBe(false);
		expect(budgetLines(phonesLeftOut)).toContain(
			`  over  whole scene, phones and tablets on etc2: ${sum}, ${overBy}; the budget file leaves etc2 out`,
		);
		expect(budgetLines(phonesLeftOut)).toContain(
			'GPU paths that the budget file supports: bc7, rgba8. A check on another path is reported, and cannot fail the run.',
		);
		expect(phonesLeftOut.warnings.filter((line) => line.includes('engine memory'))).toHaveLength(2);
		const firstViewLeftOut = await budgetOfMaximum(11, true, ['bc7']);
		expect(firstViewLeftOut.pass).toBe(false);
		// A margin smaller than what the sum leaves out, as measured, warns and does not fail.
		const within = await budgetOfMaximum(12, true);
		expect(within.pass).toBe(true);
		expect(within.engineChecks.every((entry) => entry.verdict === 'warn')).toBe(true);
		expect(budgetLines(within)).toContain(
			`  warn  first view, phones and tablets on astc: ${sum}, ${MiB(12 * 2 ** 20 - load)} below the maximum, before what is not counted, within the uncounted allowance`,
		);
		expect(budgetLines(within).some((line) => line.startsWith('warning:'))).toBe(false);
		// A margin of the allowance or more passes.
		const roomyMiB = Math.ceil((load + UNCOUNTED_ALLOWANCE_BYTES) / 2 ** 20);
		const roomy = await budgetOfMaximum(roomyMiB, true);
		expect(roomy.engineChecks.every((entry) => entry.verdict === 'pass')).toBe(true);
		expect(budgetLines(roomy)).toContain(
			`  pass  first view, phones and tablets on astc: ${sum}, ${MiB(roomyMiB * 2 ** 20 - load)} below the maximum, before what is not counted`,
		);
		// The margin is not free room: the report names what the sum leaves out, with the measured
		// figures and the allowance, after the engine memory lines.
		const engineLines = budgetLines(roomy);
		const notCounted = engineLines.findIndex((line) => line.startsWith('  not counted:'));
		expect(engineLines[notCounted]).toBe(
			"  not counted: the buffers of loading, the page's own data and the gaps between what the engine holds. A game's scene of 466.9 MiB, loaded at once, peaked 139 to 218 MiB above its sum. A margin smaller than 218.0 MiB, the uncounted allowance, warns.",
		);
		expect(engineLines[notCounted - 1]).toStartWith(
			'  pass  whole scene, desktops and laptops on rgba8',
		);
	});

	it('reports engine memory without a budget file, and fails nothing', async () => {
		// Light maps at the largest side that the engine loads, with their directions: together more
		// than the preset's maximum on every path. Their data files are sparse, as the command reads
		// their sizes alone.
		const light = join(folder, 'huge-light');
		mkdirSync(light, { recursive: true });
		const side = 4096;
		const maps = Array.from({ length: 16 }, (_, k) => `huge-${k}`);
		for (const name of maps) {
			writeFileSync(
				join(light, `${name}.json`),
				JSON.stringify({
					format: 'null3d.baked-light',
					version: 2,
					kind: 'light-map',
					encoding: 'rgb8',
					width: side,
					height: side,
					radianceFile: `${name}.bin`,
					directionFile: `${name}-dir.bin`,
				}),
			);
			for (const file of [`${name}.bin`, `${name}-dir.bin`]) {
				writeFileSync(join(light, file), '');
				truncateSync(join(light, file), side * side * 3);
			}
		}
		const scene = sceneOf(
			{ lightMaps: maps.map((name) => ({ file: `huge-light/${name}.json`, firstView: true })) },
			'scene.json',
		);
		const unchecked = await sceneBudget(join(folder, 'scene.json'), scene, undefined);
		expect(unchecked.errors).toEqual([]);
		expect(unchecked.engineChecks.every((entry) => !entry.pass)).toBe(true);
		expect(unchecked.engineChecks.map((entry) => entry.verdict)).not.toContain('FAIL');
		expect(unchecked.pass).toBe(true);
		const lines = budgetLines(unchecked);
		expect(lines).toContain(
			'  Without a budget file nothing fails, and a load over the maximum shows as over.',
		);
		expect(lines.filter((line) => line.startsWith('  over  first view, '))).toHaveLength(5);
		expect(lines.some((line) => line.includes('on rgba8:'))).toBe(true);
		// A budget file without gpuPaths supports every path, so the same load fails.
		const checked = await sceneBudget(
			join(folder, 'scene.json'),
			scene,
			budgetOf({}, join(folder, 'budget.json')),
		);
		expect(checked.pass).toBe(false);
		expect(
			checked.engineChecks
				.filter((entry) => entry.verdict === 'FAIL')
				.map((entry) => `${entry.part} ${entry.devices} ${entry.path}`),
		).toEqual([
			'firstView desktops bc7',
			'firstView phones astc',
			'firstView desktops astc',
			'firstView phones etc2',
			'firstView desktops rgba8',
			'scene phones astc',
			'scene phones etc2',
		]);
		expect(budgetLines(checked)).not.toContain(
			'  Without a budget file nothing fails, and a load over the maximum shows as over.',
		);
	});

	it("reads a light map that the scene names as the engine does, and gives the engine's reasons", async () => {
		const light = join(folder, 'named-light');
		mkdirSync(light, { recursive: true });
		const metadata = {
			format: 'null3d.baked-light',
			version: 2,
			kind: 'light-map',
			encoding: 'rgb8',
			width: 4,
			height: 4,
			radianceFile: 'page.bin',
		};
		writeFileSync(join(light, 'page.bin'), new Uint8Array(4 * 4 * 3));
		const texts: Record<string, string> = {
			cut: JSON.stringify(metadata).slice(0, 40),
			grid: JSON.stringify({ ...metadata, kind: 'probe-grid' }),
			// The engine reads metadata of any size: the scan's size limit is for folders alone.
			padded: `${JSON.stringify(metadata)}${' '.repeat(2 ** 20)}`,
			remote: JSON.stringify({ ...metadata, radianceFile: 'https://cdn.example/page.bin' }),
			// A byte-order mark, which the engine's download drops.
			marked: `\uFEFF${JSON.stringify(metadata)}`,
		};
		for (const [name, text] of Object.entries(texts))
			writeFileSync(join(light, `${name}.json`), text);
		const result = await sceneBudget(
			join(folder, 'scene.json'),
			sceneOf(
				{
					lightMaps: Object.keys(texts).map((name) => ({
						file: `named-light/${name}.json`,
						firstView: true,
					})),
				},
				'scene.json',
			),
			undefined,
		);
		// The engine's loader reads a light map's metadata through the shared reader.
		const engineReason = (text: string) => {
			try {
				readLightMap(text);
			} catch (error) {
				return (error as Error).message;
			}
			throw new Error('the engine reads it');
		};
		expect(result.errors).toEqual([
			`named-light/cut.json: ${engineReason(texts.cut ?? '')}`,
			`named-light/grid.json: ${engineReason(texts.grid ?? '')}`,
		]);
		expect(result.warnings).toContain(
			'named-light/remote.json: its radianceFile is not checked: another site serves it, at https://cdn.example/page.bin, so its download is not counted',
		);
		// The texture's size comes from the metadata, so the map on another site counts on the GPU.
		expect(
			result.textures
				.filter((entry) => entry.name.startsWith('named-light/'))
				.map((entry) => [entry.name, entry.width, entry.height]),
		).toEqual([
			['named-light/padded.json', 4, 4],
			['named-light/remote.json', 4, 4],
			['named-light/marked.json', 4, 4],
		]);
		expect(result.files.map((entry) => entry.path)).toContain('named-light/page.bin');
	});

	it('counts the placed triangles and draws, and every level apart', async () => {
		const result = await report();
		const figures = (name: string) => result.classes.find((entry) => entry.name === name)?.scene;
		expect([figures('room')?.triangles, figures('room')?.draws]).toEqual([1, 1]);
		expect(figures('room')?.allLevels).toEqual({ triangles: 3, draws: 3 });
		expect([figures('prop')?.triangles, figures('prop')?.draws]).toEqual([4, 4]);
		expect([figures('hero')?.triangles, figures('hero')?.draws]).toEqual([6, 6]);
		expect(result.total.firstView.triangles).toBe(1);
	});

	it("counts each pass's distinct keys on each API, and the shadows of the casters alone", async () => {
		const result = await report();
		// At Medium, WebGPU draws no prepass here; WebGL2 draws its own, and its bounce light.
		// Medium runs no occlusion culling, so the occluders' keys are listed apart.
		expect(result.apis).toEqual({
			webgpu: { prepass: 'depth-template', causes: [], occlusion: false },
			webgl2: {
				prepass: 'own-vertex-shader',
				causes: ["the preset's own prepass", 'bounce light'],
				occlusion: false,
			},
		});
		expect(result.total.scene.pipelines).toEqual({
			webgpu: { main: 2, shadow: 1, prepass: 1, occluders: 1, total: 3 },
			webgl2: { main: 2, shadow: 1, prepass: 2, occluders: 0, total: 5 },
		});
		expect(result.models[0]?.pipelines.webgpu.main).toEqual([
			'instanced_standard_maps 0x00000020 0x00000000 1',
		]);
		expect(result.models[0]?.pipelines.webgl2).toEqual({
			main: ['instanced_standard_maps 0x00000020 0x00000088 1'],
			shadow: ['shadow_depth 0x00004000 0x00000004 1'],
			prepass: ['instanced_standard_maps 0x00001020 0x00000000 1'],
			occluders: [],
		});
		const lines = budgetLines(result);
		expect(lines).toContain(
			'    pipelines: WebGPU 3 (2 main, 1 shadow, 1 prepass, 1 occluder); WebGL2 5 (2 main, 1 shadow, 2 prepass)',
		);
		expect(lines).toContain('  WebGPU Medium: no depth prepass, no occlusion culling');
		expect(lines).toContain(
			"  WebGL2 Medium: a depth prepass for the preset's own prepass, bounce light",
		);
	});

	it("takes the preset of the command over the scene file's, and counts its prepass", async () => {
		const scene = sceneOf(
			{ ...JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')), sunShadows: true },
			'scene.json',
		);
		const high = await sceneBudget(
			join(folder, 'scene.json'),
			{ ...scene, preset: 'high' },
			undefined,
		);
		expect(high.apis.webgpu.causes).toEqual(['contact shadows', 'bounce light']);
		// High runs occlusion culling on a desktop's WebGPU, whose occluders take a pipeline for
		// each depth key; WebGL2 has none.
		expect(high.apis.webgpu.occlusion).toBe(true);
		expect(high.apis.webgl2.occlusion).toBe(false);
		const webgpu = high.total.scene.pipelines.webgpu;
		expect(webgpu.occluders).toBeGreaterThan(0);
		expect(webgpu.total).toBe(webgpu.main + webgpu.shadow + webgpu.prepass + webgpu.occluders);
		expect(budgetLines(high)).toContain(
			'  WebGPU High: a depth prepass for contact shadows, bounce light; occlusion culling on desktops and laptops',
		);
		expect(high.models[0]?.pipelines.webgpu.main).toEqual([
			'instanced_standard_maps 0x00000020 0x00000088 1',
		]);
	});

	it('keeps the materials that a model entry names as its file gives them', async () => {
		const keysOf = async (fileMaterials: string[]) => {
			const scene = sceneOf(
				{ models: [{ file: 'props/cup.glb', materials: 'unlit', fileMaterials }] },
				'scene.json',
			);
			const result = await sceneBudget(join(folder, 'scene.json'), scene, undefined);
			return result.models[0]?.pipelines.webgpu.main;
		};
		expect(await keysOf([])).toEqual(['instanced_unlit_map 0x00000000 0x00000000 1']);
		expect(await keysOf(['cup'])).toEqual(['instanced_standard_maps 0x00000000 0x00000000 1']);
	});

	it('checks the limits of each class and of the scene, and fails the command when one fails', async () => {
		const result = await report();
		expect(
			result.checks.map((entry) => [entry.scope, entry.part, entry.limit, entry.path, entry.pass]),
		).toEqual([
			['room', 'firstView', 'draws', undefined, true],
			['prop', 'scene', 'triangles', undefined, false],
			['scene', 'scene', 'residentBytes', 'bc7', true],
			['scene', 'scene', 'residentBytes', 'astc', true],
			['scene', 'scene', 'residentBytes', 'etc2', true],
			['scene', 'scene', 'residentBytes', 'rgba8', true],
			['scene', 'scene', 'copyBytes', 'bc7', true],
			['scene', 'scene', 'copyBytes', 'astc', false],
			['scene', 'scene', 'copyBytes', 'etc2', false],
			['scene', 'scene', 'copyBytes', 'rgba8', true],
		]);
		expect(result.pass).toBe(false);
		expect(budgetLines(result)).toContain(
			'  FAIL  prop, whole scene, placed triangles: 4 over 3 by 1',
		);
		const out = join(scratch, 'out/report.json');
		const code = await assets([
			'budget',
			join(folder, 'scene.json'),
			'--budget',
			join(folder, 'budget.json'),
			'--report',
			out,
		]);
		expect(code).toBe(1);
		expect(JSON.parse(readFileSync(out, 'utf8')).total.scene.files).toBe(9);
	});

	it('prints a limit that fails by a few bytes in MiB, with the bytes over it', async () => {
		const scene = sceneOf(
			JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')),
			'scene.json',
		);
		const figures = await sceneBudget(join(folder, 'scene.json'), scene, undefined);
		const astc = figures.total.firstView.residentBytes.astc;
		const result = await sceneBudget(
			join(folder, 'scene.json'),
			scene,
			budgetOf(
				{
					classes: [{ name: 'room', models: 'room/**' }],
					load: { firstView: { residentBytes: { astc: astc - 3, default: astc } } },
				},
				join(folder, 'budget.json'),
			),
		);
		const shown = `${(astc / 2 ** 20).toFixed(1)} MiB`;
		expect(budgetLines(result)).toContain(
			`  FAIL  scene, first view, textures in GPU memory on astc: ${shown} over ${shown} by 3 bytes`,
		);
		expect(budgetLines(result)).toContain(
			`  pass  scene, first view, textures in GPU memory on bc7: ${(figures.total.firstView.residentBytes.bc7 / 2 ** 20).toFixed(1)} MiB within ${shown}`,
		);
		expect(result.pass).toBe(false);
		// A GPU path that the budget file leaves out is still checked, and cannot fail the run.
		const bc7Only = await sceneBudget(
			join(folder, 'scene.json'),
			scene,
			budgetOf(
				{
					classes: [{ name: 'room', models: 'room/**' }],
					load: {
						gpuPaths: ['bc7'],
						firstView: { residentBytes: { astc: astc - 3, default: astc } },
					},
				},
				join(folder, 'budget.json'),
			),
		);
		expect(bc7Only.pass).toBe(true);
		expect(bc7Only.checks.find((entry) => entry.path === 'astc')).toMatchObject({
			pass: false,
			supported: false,
		});
		expect(budgetLines(bc7Only)).toContain(
			`  over  scene, first view, textures in GPU memory on astc: ${shown} over ${shown} by 3 bytes; the budget file leaves astc out`,
		);
	});

	/** The budget of a scene of one model of the props folder, with the model's name taken out. */
	async function budgetOfOne(path: string) {
		const name = basename(path);
		const scene = join(folder, `${name}.json`);
		const json = { models: [{ file: `props/${name}` }] };
		writeFileSync(scene, JSON.stringify(json));
		const result = await sceneBudget(scene, sceneOf(json, scene), undefined);
		return JSON.parse(JSON.stringify(result).replaceAll(name, 'cup.glb'));
	}

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const io = await glTFIO();
		const doc = await io.read(join(folder, 'props/cup.glb'));
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const { older, newer } = writeMeshoptCopies(
			await io.writeBinary(doc),
			join(folder, 'props/cup-meshopt'),
		);
		const ext = await budgetOfOne(older);
		expect(ext.errors).toEqual([]);
		expect(ext.models[0].placed.triangles).toBe(3);
		expect(await budgetOfOne(newer)).toEqual(ext);
	});

	it('reads a model with Draco data as it reads the model without it', async () => {
		const draco3d = createRequire(import.meta.url)('draco3d');
		const io = new NodeIO()
			.registerExtensions([KHRTextureBasisu, EXTMeshGPUInstancing, KHRDracoMeshCompression])
			.registerDependencies({
				'draco3d.encoder': await draco3d.createEncoderModule(),
				'draco3d.decoder': await draco3d.createDecoderModule(),
			});
		const doc = await io.read(join(folder, 'props/cup.glb'));
		doc.createExtension(KHRDracoMeshCompression).setRequired(true);
		const path = join(folder, 'props/cup-draco.glb');
		writeFileSync(path, await io.writeBinary(doc));
		const plain = await budgetOfOne(join(folder, 'props/cup.glb'));
		const draco = await budgetOfOne(path);
		expect(draco.errors).toEqual([]);
		expect(draco.models[0].placed).toEqual(plain.models[0].placed);
		expect(draco.models[0].placed.triangles).toBe(3);
	});

	it('names a model once when its JSON reads but its data does not', async () => {
		// The model's JSON reads, and the buffer file that it names is missing.
		const json = {
			asset: { version: '2.0' },
			buffers: [{ byteLength: 36, uri: 'short.bin' }],
			bufferViews: [{ buffer: 0, byteLength: 36 }],
			accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
			meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
			nodes: [{ mesh: 0 }],
			scenes: [{ nodes: [0] }],
		};
		writeFileSync(join(folder, 'props/short.gltf'), JSON.stringify(json));
		const scene = join(folder, 'short.json');
		writeFileSync(scene, JSON.stringify({ models: [{ file: 'props/short.gltf' }] }));
		expect(await assets(['budget', scene])).toBe(1);
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		const line =
			printed.split('\n').find((text) => text.includes('props/short.gltf cannot be read')) ?? '';
		expect(line).toContain('error: props/short.gltf cannot be read: ');
		expect(line.split('short.gltf')).toHaveLength(2);
	});

	it('names a file that cannot be read, and exits with 1', async () => {
		const scene = join(folder, 'missing.json');
		writeFileSync(scene, JSON.stringify({ models: [{ file: 'props/none.glb' }] }));
		expect(await assets(['budget', scene])).toBe(1);
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		expect(printed).toContain('error: props/none.glb cannot be read');
	});
});
