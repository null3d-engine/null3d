// The group-card levels of a mesh of leaf cards made in code, on the sketch's side: which
// materials they take and why others keep the levels that thin the cards, what the plan hands the
// task, what the levels draw with, and what frees it. A fake core makes the meshes, stand-ins for
// the textures and materials record what the plan makes, and a stand-in for the planner's start
// answers each plan, so the tests need no GPU and no job worker; the task's own step is tested in
// levels-task.test.ts and card-groups.test.ts.
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { VERTEX_ATTRIBUTES, VERTEX_TYPE_SNORM8, VERTEX_TYPE_UNORM8 } from '../generated/gpu';
import type { CoreGlue } from '../shared/core';
import { groupSetup } from './card-group-levels';
import type { GroupsOutput, LevelsTaskInput, LevelsTaskOutput } from './levels-task';
import { CoreMemory } from './memory';
import {
	Geometry,
	type Material,
	type MaterialFollower,
	type MeshArrays,
	type StandardOptions,
} from './resources';
import type { Texture } from './textures';

/** The bits that give attribute `location` the type `type` in a vertex format. */
const typeBits = (location: number, type: number) => {
	const attribute = VERTEX_ATTRIBUTES[location];
	return attribute ? attribute[3].indexOf(type) << attribute[2] : 0;
};

/** A format with first texture coordinates and normals of 8-bit fractions. */
const FORMAT = (VERTEX_ATTRIBUTES[2]?.[0] ?? 0) | typeBits(1, VERTEX_TYPE_SNORM8);

/** A stand-in for a texture, with what the group step reads of one. */
const texture = (extra: Record<string, unknown> = {}) =>
	({
		uvSet: 0,
		depth: 1,
		wrap: ['repeat', 'clamp'],
		premultiplied: false,
		live: true,
		...extra,
	}) as unknown as Texture;

/** A stand-in for a standard material that cuts out its alpha with a base color map. */
function leaves(options: Partial<StandardOptions> = {}, given: Record<string, unknown> = {}) {
	return {
		live: true,
		name: 'leaves',
		mapState: { features: 0, options: { alphaMode: 'mask', map: texture(), ...options }, given },
		followers: undefined,
	} as unknown as Material;
}

/** The plans that reached the planner's start, and the answer that each one gets. */
const asked: LevelsTaskInput[] = [];
let answer: (input: LevelsTaskInput) => LevelsTaskOutput;

mock.module('./mesh-levels', () => ({
	planLevels: async (input: LevelsTaskInput) => {
		asked.push(input);
		return answer(input);
	},
}));

/** Three group-card levels of one quad each, and a generated texture for each map. */
function groupsFor(input: LevelsTaskInput): GroupsOutput {
	const quad = (k: number) => ({
		streams: [
			new Float32Array([0, 0, k, 1, 0, k, 1, 1, k, 0, 1, k]),
			new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
			new Float32Array([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]),
		],
		indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
	});
	return {
		levels: [quad(0), quad(1), quad(2)],
		maps: (input.groups?.maps ?? []).map(() => ({
			width: 8,
			height: 8,
			data: new Uint8Array(256),
		})),
	};
}

beforeEach(() => {
	setErrorFixes(ERROR_FIXES);
	asked.length = 0;
	answer = (input) => ({
		levels: [0.01, 0.02, 0.04].map((error) => ({ indices: new Uint32Array(3), error })),
		side: 1,
		ms: 0,
		...(input.groups && { groups: groupsFor(input) }),
	});
});

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
	warn = spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

/** What the stand-ins for the textures and the materials made, and the meshes that the core made. */
interface Made {
	textures: (Texture & { options: Record<string, unknown> })[];
	materials: (Material & {
		options: StandardOptions;
		sets: unknown[];
		mapSets: unknown[];
	})[];
	reads: Texture[];
	/** Each mesh's vertex type fields, by the order the core made them. */
	typeFields: number[];
	destroyed: number[];
}

/** A geometry whose fake core makes meshes and levels, with stand-ins for textures and materials. */
function engine(readFails?: string) {
	const memory = new WebAssembly.Memory({ initial: 64 });
	const staging = 4096;
	const made: Made = { textures: [], materials: [], reads: [], typeFields: [], destroyed: [] };
	const vertices = new Map<number, number>();
	let next = 1;
	const glue = {
		meshArrays: () => staging,
		createMeshFromArrays: (count: number, _indices: number, _layout: number, fields: number) => {
			const id = next++;
			vertices.set(id, count);
			made.typeFields.push(fields);
			return id;
		},
		createLevelMesh: () => next++,
		createLevelCopy: () => next++,
		meshPlanningPart: (mesh: number) => {
			new Uint32Array(memory.buffer, staging, 6).set([1, vertices.get(mesh) ?? 0, 6, FORMAT, 0, 0]);
			return staging;
		},
		setMeshLevels: () => 0,
		setMeshPieceList: () => 1,
		destroyMeshes: (count: number) => {
			made.destroyed.push(...new Uint32Array(memory.buffer, staging, count));
			return 0;
		},
		updateVertices: () => 0,
		meshRadius: () => 1,
		meshCenter: () => 0,
		meshVertexCount: (mesh: number) => vertices.get(mesh) ?? 0,
		meshFormat: () => FORMAT,
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	} as unknown as CoreGlue;
	const core = new CoreMemory(glue, memory);
	const geometry = new Geometry(core);
	const textures = {
		texelReadsOff: false,
		reads: {
			read: async (read: Texture) => {
				made.reads.push(read);
				if (readFails) throw new Error(readFails);
				return { width: 4, height: 2, data: new Uint8Array(32) };
			},
		},
		fromData: (options: Record<string, unknown>) => {
			const made1 = { options, live: true, uvSet: 0, destroy: () => (made1.live = false) };
			made.textures.push(made1 as unknown as Made['textures'][number]);
			return made1;
		},
	};
	const materials = {
		standard: (options: StandardOptions) => {
			const copy = {
				options,
				core,
				id: 100 + made.materials.length,
				live: true,
				name: options.name,
				sets: [] as unknown[],
				mapSets: [] as unknown[],
				set: (values: unknown) => copy.sets.push(values),
				setMaps: (changes: unknown) => copy.mapSets.push(changes),
				destroy: () => (copy.live = false),
			};
			made.materials.push(copy as unknown as Made['materials'][number]);
			return copy;
		},
	};
	geometry.makers = { textures, materials } as unknown as Geometry['makers'];
	return { geometry, made };
}

/** A crown's arrays: one quad, whose levels the stand-in for the planner makes. */
const crown = (extra: Partial<MeshArrays> = {}): MeshArrays => ({
	positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
	normals: new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127, 0, 0, 127]),
	uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
	indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
	levels: false,
	...extra,
});

/** The followers of a material, as the copies of its group-card levels register them. */
const followersOf = (material: Material): MaterialFollower[] => [
	...((material as { followers?: Set<MaterialFollower> }).followers ?? []),
];

describe('the materials whose maps a plan paints into group cards', () => {
	test('take a standard material that cuts out with a base color map, and read its maps once', () => {
		const color = texture();
		const normal = texture({ wrap: ['mirror', 'mirror'] });
		const light = texture({ uvSet: 1 });
		const setup = groupSetup(
			leaves(
				{ map: color, emissiveMap: color, normalMap: normal, lightMap: light, alphaCutoff: 0.4 },
				{
					opacity: 0.8,
				},
			),
			FORMAT,
		);
		if (typeof setup === 'string') throw new Error(setup);
		// The base color first; a texture that two color slots read is one map; a map at the second
		// texture coordinates stays the material's own.
		expect(setup.maps.map(({ texture, kind }) => [texture, kind])).toEqual([
			[color, 'color'],
			[normal, 'normal'],
		]);
		expect(setup.maps.map(({ wrapS, wrapT }) => [wrapS, wrapT])).toEqual([
			[10497, 33071],
			[33648, 33648],
		]);
		expect(setup.slots).toEqual([
			['map', 0],
			['normalMap', 1],
			['emissiveMap', 0],
		]);
		// The cutoff over the opacity that `set` gave after creation.
		expect(setup.cutoff).toBeCloseTo(0.5);
	});

	const refused: [string, Material, number, RegExp][] = [
		[
			'a material that is not a standard one',
			{ live: true, mapState: undefined } as unknown as Material,
			FORMAT,
			/not a standard material/,
		],
		['an opaque material', leaves({ alphaMode: 'opaque' }), FORMAT, /does not cut out/],
		[
			'a material without a base color map',
			leaves({ map: undefined }),
			FORMAT,
			/no base color map/,
		],
		[
			'a base color map at the second texture coordinates',
			leaves({ map: texture({ uvSet: 1 }) }),
			FORMAT,
			/second texture coordinates/,
		],
		['a mesh without texture coordinates', leaves(), 0, /no texture coordinates/],
		[
			'texture coordinates of 8-bit fractions',
			leaves(),
			FORMAT | typeBits(2, VERTEX_TYPE_UNORM8),
			/too coarse/,
		],
		[
			'maps that a transform moves',
			leaves({ uvTransform: { repeat: [2, 2] } }),
			FORMAT,
			/uvTransform/,
		],
		[
			'a map of its own transform',
			leaves({ mapUvTransforms: { map: { rotation: 1 } } }),
			FORMAT,
			/transform of its own/,
		],
		[
			'colors multiplied by alpha',
			leaves({ map: texture({ premultiplied: true }) }),
			FORMAT,
			/multiplied by alpha/,
		],
		['a texture of layers', leaves({ normalMap: texture({ depth: 4 }) }), FORMAT, /4 layers/],
		['a displacement map', leaves({ displacementMap: texture() }), FORMAT, /displacement map/],
	];
	for (const [name, material, format, reason] of refused)
		test(`refuse ${name}, with the reason`, () => {
			const setup = groupSetup(material, format);
			expect(typeof setup).toBe('string');
			expect(setup as string).toMatch(reason);
		});
});

describe('the group-card levels of a mesh made in code', () => {
	test('hand the task the maps and draw each level with a copy that reads the new textures', async () => {
		const { geometry, made } = engine();
		const normal = texture();
		const material = leaves({ normalMap: normal, roughness: 0.7 }, { color: '#80ff80' });
		const mesh = geometry.fromArrays(crown());
		const levels = await mesh.buildLevels({ cards: true, material });
		expect(asked).toHaveLength(1);
		const groups = asked[0]?.groups;
		expect(groups?.maps.map(({ kind, width, height }) => [kind, width, height])).toEqual([
			['color', 4, 2],
			['normal', 4, 2],
		]);
		expect(groups?.seed).toBe(1);
		expect(groups?.cutoff).toBe(0.5);
		expect(made.reads).toHaveLength(2);
		// A texture for each map: color in sRGB, the rest linear, each with mip levels, clamped.
		expect(made.textures.map(({ options }) => options.colorSpace)).toEqual(['srgb', 'linear']);
		expect(made.textures.every(({ options }) => options.mipmaps && options.wrap === 'clamp')).toBe(
			true,
		);
		// One copy of the material, with the values that `set` gave since, whose maps read them.
		expect(made.materials).toHaveLength(1);
		const copy = made.materials[0] as Made['materials'][number];
		expect(copy.options.map).toBe(made.textures[0] as Texture);
		expect(copy.options.normalMap).toBe(made.textures[1] as Texture);
		expect(copy.options.roughness).toBe(0.7);
		expect(copy.options.color).toBe('#80ff80');
		expect(copy.name).toBe('leaves cards');
		// Each level is a mesh of its own, in the base mesh's vertex types, drawn with the copy.
		expect(levels).toHaveLength(3);
		expect(levels.every((level) => level.material === copy)).toBe(true);
		expect(levels.map((level) => level.error)).toEqual([0.01, 0.02, 0.04]);
		expect(new Set(made.typeFields).size).toBe(1);
		expect(warn).not.toHaveBeenCalled();
	});

	test('pass the material’s later changes on to the copy as they fit it', async () => {
		const { geometry, made } = engine();
		const material = leaves();
		await geometry.fromArrays(crown()).buildLevels({ cards: true, material });
		const copy = made.materials[0] as Made['materials'][number];
		const [follower] = followersOf(material);
		follower?.set({ roughness: 0.2, uvTransform: { repeat: [2, 2] } });
		expect(copy.sets).toEqual([
			{ roughness: 0.2, uvTransform: undefined, mapUvTransforms: undefined },
		]);
		// A map at the first texture coordinates would read the leaves at the cells' places.
		follower?.setMaps({ normalMap: texture() });
		expect(copy.mapSets).toEqual([]);
		const light = texture({ uvSet: 1 });
		follower?.setMaps({ map: texture({ uvSet: 1 }), lightMap: light, aoMap: null });
		expect(copy.mapSets).toEqual([{ lightMap: light, aoMap: null }]);
	});

	for (const [name, end] of [
		['setLevels', (mesh) => mesh.setLevels([])],
		['updateVertices', (mesh) => mesh.updateVertices('positions', new Float32Array(12))],
		['destroy', (mesh) => mesh.destroy()],
	] as [string, (mesh: ReturnType<Geometry['fromArrays']>) => void][])
		test(`free the copy and its textures on ${name}`, async () => {
			const { geometry, made } = engine();
			const material = leaves();
			const mesh = geometry.fromArrays(crown());
			const levels = await mesh.buildLevels({ cards: true, material });
			const ids = levels.map((level) => level.mesh.id);
			expect(followersOf(material)).toHaveLength(1);
			end(mesh);
			expect(made.materials.every((copy) => !copy.live)).toBe(true);
			expect(made.textures.every((generated) => !generated.live)).toBe(true);
			expect(followersOf(material)).toHaveLength(0);
			for (const id of ids) expect(made.destroyed).toContain(id);
		});

	test('free the earlier plan’s copy once a new plan’s levels arrive, and spare one a swap freed', async () => {
		const { geometry, made } = engine();
		const material = leaves();
		const mesh = geometry.fromArrays(crown());
		await mesh.buildLevels({ cards: true, material });
		const first = made.materials[0] as Made['materials'][number];
		const firstTextures = made.textures.slice();
		await mesh.buildLevels({ cards: true, material });
		expect(first.live).toBe(false);
		expect(firstTextures.every((generated) => !generated.live)).toBe(true);
		expect(followersOf(material)).toHaveLength(1);
		const second = made.materials[1] as Made['materials'][number];
		expect(second.live).toBe(true);
		// A scene swap frees the materials first: the mesh's destroy then frees nothing twice.
		(second as { live: boolean }).live = false;
		let destroys = 0;
		second.destroy = () => {
			destroys++;
			return false;
		};
		mesh.destroy();
		expect(destroys).toBe(0);
	});

	test('share a running plan only with a call of the same material', async () => {
		const { geometry } = engine();
		const material = leaves();
		const mesh = geometry.fromArrays(crown());
		const one = mesh.buildLevels({ cards: true, material });
		expect(mesh.buildLevels({ cards: true, material })).toBe(one);
		const other = mesh.buildLevels({ cards: true, material: leaves() });
		expect(other).not.toBe(one);
		await other;
	});

	test('keep the thinned cards with a warning when the material does not fit', async () => {
		const { geometry, made } = engine();
		const mesh = geometry.fromArrays(crown());
		const levels = await mesh.buildLevels({
			cards: true,
			material: leaves({ alphaMode: 'blend' }),
		});
		expect(asked[0]?.groups).toBeUndefined();
		expect(levels).toHaveLength(3);
		expect(levels.every((level) => level.material === undefined)).toBe(true);
		expect(made.materials).toHaveLength(0);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/keep every second card.*does not cut out/);
	});

	test('keep the thinned cards when a read of the maps fails', async () => {
		const { geometry } = engine('the texture was destroyed');
		const mesh = geometry.fromArrays(crown());
		await mesh.buildLevels({ cards: true, material: leaves() });
		expect(asked[0]?.groups).toBeUndefined();
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/did not arrive: the texture was destroyed/);
	});

	test('keep the thinned cards in hold mode, which reads no texels', async () => {
		const { geometry, made } = engine();
		const textures = geometry.makers?.textures as unknown as { texelReadsOff: boolean };
		textures.texelReadsOff = true;
		const mesh = geometry.fromArrays(crown());
		await mesh.buildLevels({ cards: true, material: leaves() });
		expect(asked[0]?.groups).toBeUndefined();
		expect(made.reads).toHaveLength(0);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/hold mode and replays draw no frame/);
	});

	test('keep the thinned cards, with the step’s reason, when the task refuses them', async () => {
		const { geometry, made } = engine();
		answer = () => ({
			levels: [{ indices: new Uint32Array(3), error: 0.01 }],
			side: 1,
			ms: 0,
			groupsRefused: 'a card repeats its texture',
		});
		const mesh = geometry.fromArrays(crown());
		const levels = await mesh.buildLevels({ cards: true, material: leaves() });
		expect(levels).toHaveLength(1);
		expect(made.materials).toHaveLength(0);
		expect(String(warn.mock.calls[0]?.[0])).toMatch(/a card repeats its texture/);
	});

	test('take the material from the levels option when the mesh is made', async () => {
		const { geometry } = engine();
		const material = leaves();
		const mesh = geometry.fromArrays(crown({ levels: { cards: true, material } }));
		const levels = await mesh.buildLevels({ cards: true, material });
		expect(asked).toHaveLength(1);
		expect(asked[0]?.groups).toBeDefined();
		expect(levels).toHaveLength(3);
	});
});

describe('the download of the group-card code', () => {
	const source = (path: string) => readFileSync(join(import.meta.dir, path), 'utf8');
	const staticImports = (text: string, name: string) =>
		[...text.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)].filter(
			([, type, from]) => !type && from?.endsWith(name),
		);

	test('loads on the sketch’s side only with a plan that asks for group cards', () => {
		const resources = source('resources.ts');
		expect(staticImports(resources, 'card-group-levels')).toEqual([]);
		expect(resources).toContain("import('./card-group-levels')");
	});

	test('loads the step on the worker only with a plan that brings maps', () => {
		for (const file of ['levels-task.ts', 'mesh-levels.ts', 'card-group-levels.ts'])
			expect(staticImports(source(file), 'card-groups.js')).toEqual([]);
		expect(source('levels-task.ts')).toContain("import('../../levels/card-groups.js')");
	});
});
