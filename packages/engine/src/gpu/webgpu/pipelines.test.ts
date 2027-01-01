import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { scaledBudget } from '../../../../../tests/lib/run-budget.ts';
import { everyWgslShader } from '../../../../../tests/lib/shader-builds.ts';
import * as G from '../../generated/gpu';
import type { DeviceShaders, ShaderVariants } from '../../generated/shaders';
import type { CustomShader } from '../../shared/images';
import { LEFT_OUT_PARTS, type LeftOutPart } from '../../shared/left-out';
import { locationOfAttribute } from '../vertex-format';
import { engineTemplates } from '../webgl2/programs';
import * as parts from './entry-part';
import { entryPart } from './entry-part';
import { leaveOut } from './leave-out';
import { overridesOf } from './override-reads';
import { COMPUTE_MAPS_BIT, Pipelines } from './pipelines';

const scope = globalThis as Record<string, unknown>;
const GLOBALS = { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } };
beforeAll(() => Object.assign(scope, GLOBALS));
afterAll(() => {
	for (const name of Object.keys(GLOBALS)) delete scope[name];
});

/**
 * Every WGSL build the shader compiler wrote, as this device's pipeline builders see them. The
 * pipeline layouts come from the WGSL side of a build alone, and the WebGL2 modules hold most of
 * the set's bytes, so the check reads the WGSL modules and holds a fraction of the whole set.
 */
const SHADERS = await everyWgslShader();

/** WebGPU's default limits, which every device offers and the engine stays within. */
const LIMITS = {
	sampledTextures: 16,
	samplers: 16,
	uniformBuffers: 12,
	storageBuffers: 8,
	storageTextures: 4,
	bindGroups: 4,
	bindGroupsPlusVertexBuffers: 24,
	dynamicUniformBuffers: 8,
	dynamicStorageBuffers: 4,
};

const STAGES = { vertex: 1, fragment: 2, compute: 4 };

/** Every combination of the bits of `bits`. */
function combinations(bits: number): number[] {
	const words = [0];
	for (let bit = 1; bit !== 0 && bit <= bits; bit = (bit << 1) >>> 0)
		if (bits & bit) for (const word of [...words]) words.push((word | bit) >>> 0);
	return words;
}

/**
 * A shader a sketch wrote: a build for each combination of `bits`, whose every pipeline has the
 * entry points that the templates ask for.
 */
function customShaders(name: string, bits: number): ShaderVariants {
	// The mask pipeline's fragment is named apart from the main one, as the lit entry's own is, so a
	// test can tell which build a prepass pipeline picked.
	const pipelines = new Proxy(
		{},
		{
			get: (_target, pipeline) =>
				pipeline === 'mask'
					? { vertex: 'vs', fragment: 'fs_mask' }
					: { vertex: 'vs', fragment: 'fs' },
		},
	);
	return Object.fromEntries(
		combinations(bits).map((permutation) => [
			`${name} ${permutation}`,
			{ permutation, wgsl: { source: name, pipelines }, glsl: null },
		]),
	) as ShaderVariants;
}

/** The device's shaders, by name, from the builds that the shader compiler wrote. */
function deviceShaders(): DeviceShaders {
	return new Proxy({} as DeviceShaders, {
		get(_, name) {
			if (typeof name !== 'string') return undefined;
			const shader = SHADERS[name];
			if (!shader) throw new Error(`the shader compiler wrote no shader ${name}`);
			return shader;
		},
	});
}

/** A device whose layouts are their descriptors, so a pipeline's descriptor shows its groups. */
function fakeDevice(): GPUDevice {
	return {
		createBindGroupLayout: (descriptor: GPUBindGroupLayoutDescriptor) => descriptor,
		createPipelineLayout: (descriptor: GPUPipelineLayoutDescriptor) => descriptor,
		createShaderModule: (descriptor: GPUShaderModuleDescriptor) => ({ code: descriptor.code }),
	} as unknown as GPUDevice;
}

/** The engine's own compute templates. */
const COMPUTE_TEMPLATES = [
	G.TEMPLATE_CULL,
	G.TEMPLATE_OCCLUSION_EARLY,
	G.TEMPLATE_OCCLUSION_LATE,
	G.TEMPLATE_DEPTH_PYRAMID,
	G.TEMPLATE_SKIN,
	G.TEMPLATE_EXPOSURE_HISTOGRAM,
	G.TEMPLATE_EXPOSURE_ADAPT_HISTOGRAM,
	G.TEMPLATE_LIGHT_COUNT,
	G.TEMPLATE_LIGHT_PLACE,
	G.TEMPLATE_LIGHT_WRITE,
	G.TEMPLATE_FEATURE_ROWS,
	G.TEMPLATE_CULL_ORDER,
	G.TEMPLATE_CULL_ORDER_PREFIX,
	G.TEMPLATE_CULL_ORDER_PLACE,
];

/** The invocations that one workgroup may hold in compatibility mode by default. */
const COMPAT_WORKGROUP_INVOCATIONS = 128;

/**
 * The invocations of each workgroup that `code` declares: the product of its sizes, each a number
 * or a constant that the module declares. A size it cannot read counts as NaN, which fails a check.
 */
function workgroupSizes(code: string): number[] {
	const constants = new Map<string, number>();
	for (const [, name = '', value = ''] of code.matchAll(
		/\b(?:const|override)\s+(\w+)\s*(?::\s*\w+)?\s*=\s*(\d+)[ui]?\s*;/g,
	))
		constants.set(name, Number(value));
	return [...code.matchAll(/@workgroup_size\(([^)]*)\)/g)].map(([, sizes = '']) =>
		sizes
			.split(',')
			.map((size) => size.trim())
			.filter((size) => size !== '')
			.reduce((product, size) => {
				const value = /^\d+[ui]?$/.test(size) ? Number.parseInt(size, 10) : constants.get(size);
				return product * (value ?? Number.NaN);
			}, 1),
	);
}

/** The resources of each kind that `entries` give one shader stage. */
function stageCounts(entries: readonly GPUBindGroupLayoutEntry[], stage: number) {
	const seen = entries.filter((entry) => (entry.visibility & stage) !== 0);
	const buffers = (type: string) =>
		seen.filter((entry) => entry.buffer && (entry.buffer.type ?? 'uniform') === type).length;
	return {
		sampledTextures: seen.filter((entry) => entry.texture).length,
		samplers: seen.filter((entry) => entry.sampler).length,
		uniformBuffers: buffers('uniform'),
		storageBuffers: buffers('storage') + buffers('read-only-storage'),
		storageTextures: seen.filter((entry) => entry.storageTexture).length,
	};
}

/**
 * The faults of a pipeline layout against the default limits: each stage's resources summed over
 * its groups, its groups with the vertex buffers, and its dynamic buffers. WebGPU counts a stage's
 * resources over every entry of every group of the layout, whether or not the shader reads them,
 * so this is what the device validates.
 */
function faults(layout: GPUPipelineLayoutDescriptor, vertexBuffers: number): string[] {
	const groups = [...layout.bindGroupLayouts] as unknown as GPUBindGroupLayoutDescriptor[];
	const entries = groups.flatMap((group) => [...group.entries]);
	const found: string[] = [];
	const check = (what: string, count: number, limit: number) => {
		if (count > limit) found.push(`${what}: ${count} of ${limit}`);
	};
	for (const [name, stage] of Object.entries(STAGES)) {
		const counts = stageCounts(entries, stage);
		for (const [kind, count] of Object.entries(counts))
			check(`${name} ${kind}`, count, LIMITS[kind as keyof typeof counts]);
	}
	check('bind groups', groups.length, LIMITS.bindGroups);
	check(
		'bind groups and vertex buffers',
		groups.length + vertexBuffers,
		LIMITS.bindGroupsPlusVertexBuffers,
	);
	const dynamic = (type: string) =>
		entries.filter(
			(entry) => entry.buffer?.hasDynamicOffset && (entry.buffer.type ?? 'uniform') === type,
		).length;
	check('dynamic uniform buffers', dynamic('uniform'), LIMITS.dynamicUniformBuffers);
	check(
		'dynamic storage buffers',
		dynamic('storage') + dynamic('read-only-storage'),
		LIMITS.dynamicStorageBuffers,
	);
	return found;
}

/**
 * The descriptor of a pipeline of render template `id` that draws color and depth, from meshes of
 * vertex `format`: by default one that offers every attribute a shader can read, as floats.
 */
function renderDescriptor(
	pipelines: Pipelines,
	id: number,
	permutation: number,
	format = G.VERTEX_ALL,
) {
	return pipelines.render(id, permutation, 'rgba8unorm', 'depth32float', 1, 0, format, 0, 0);
}

/** The layout of a pipeline that the fake device made, as its descriptor. */
function layoutOf(descriptor: GPURenderPipelineDescriptor | GPUComputePipelineDescriptor) {
	return descriptor.layout as unknown as GPUPipelineLayoutDescriptor;
}

/**
 * The faults of every build of render template `id` that its shader has on this device, by build.
 * A build the shader lacks is one the engine never makes a pipeline from, so it is no fault.
 */
function templateFaults(pipelines: Pipelines, id: number): string[] {
	const found: string[] = [];
	for (const { permutation, wgsl } of Object.values(pipelines.variants(id))) {
		if (!wgsl) continue;
		const descriptor = renderDescriptor(pipelines, id, permutation);
		const buffers = [...(descriptor.vertex.buffers ?? [])].length;
		for (const fault of faults(layoutOf(descriptor), buffers))
			found.push(`${descriptor.label} (permutation ${permutation}): ${fault}`);
	}
	return found;
}

/** Every render template that the engine defines, by id. */
function renderTemplates(pipelines: Pipelines): number[] {
	return Array.from({ length: G.TEMPLATE_CUSTOM_FIRST }, (_, id) => id).filter((id) =>
		pipelines.has(id),
	);
}

/** A custom shader of `kind` that declares `textures` textures, with builds for `bits`. */
function custom(kind: CustomShader['kind'], textures: number, bits: number): CustomShader {
	return { kind, variants: customShaders(`custom ${kind}`, bits), locations: [0, 1, 2], textures };
}

/**
 * Defines a custom shader of each kind that a sketch or an add-on can write, after the engine's
 * templates, and returns their ids. A custom material's builds never read their instances by index:
 * the material compiler leaves that permutation out, and the renderer pairs it only with the
 * engine's own mesh templates. Skinning and the caster builds are the combinations that add a group.
 */
function defineEveryCustomKind(pipelines: Pipelines): number[] {
	const meshBits = G.PERMUTATION_SKIN | G.PERMUTATION_CASTER;
	const shaders = [
		custom(undefined, 0, meshBits),
		custom(undefined, G.SIZE_MAP_SLOTS, meshBits),
		// A material that reads the scene's depth takes the group after the frame's and a maps'
		// group with one slot fewer, which `materials.shader` matches by refusing an eighth texture,
		// so its fragment stage stays within the default limit.
		{ ...custom(undefined, 0, meshBits), sceneDepth: true },
		{ ...custom(undefined, G.SIZE_MAP_SLOTS - 1, meshBits), sceneDepth: true },
		custom('effect', G.SIZE_MAP_SLOTS, G.PERMUTATION_DEPTH_MULTISAMPLED),
		custom('effectGroup', 0, G.PERMUTATION_DEPTH_MULTISAMPLED),
		custom('effectFold', 0, G.PERMUTATION_DEPTH_MULTISAMPLED),
		custom('final', 0, 0),
		custom('finalBloom', 0, 0),
	];
	return shaders.map((shader, k) => {
		const id = G.TEMPLATE_CUSTOM_FIRST + k;
		pipelines.defineCustom(id, shader);
		return id;
	});
}

describe('the WebGPU pipeline layouts', () => {
	// Every template's every build, which is a few thousand pipelines, so this takes seconds.
	it(
		'keep every build of every template within the default limits per shader stage',
		() => {
			const pipelines = new Pipelines(fakeDevice(), deviceShaders());
			const templates = renderTemplates(pipelines);
			expect(templates).toContain(G.TEMPLATE_DECAL_MAPS);
			expect(templates.flatMap((id) => templateFaults(pipelines, id))).toEqual([]);
		},
		scaledBudget(120_000),
	);

	it('gives a leaf-card build its vertex record whichever shader files have arrived', () => {
		const record = locationOfAttribute(G.VERTEX_MORPH);
		// Each shader holds one build at a time, as when that build's file is the first to arrive.
		const held: Record<string, ShaderVariants> = {};
		const pipelines = new Pipelines(
			fakeDevice(),
			new Proxy({} as DeviceShaders, {
				get: (_, name) => (held[name as string] ??= {} as ShaderVariants),
			}),
		);
		const wrong: string[] = [];
		let checked = 0;
		for (const id of renderTemplates(pipelines)) {
			const one = pipelines.variants(id) as Record<string, ShaderVariants[string]>;
			const shader = Object.keys(held).find((name) => held[name] === one) as string;
			for (const [name, build] of Object.entries(SHADERS[shader] ?? {})) {
				if (!build.wgsl || !(build.permutation & G.PERMUTATION_CARDS)) continue;
				one[name] = build;
				const { label, vertex } = renderDescriptor(pipelines, id, build.permutation);
				delete one[name];
				const reads = build.wgsl.source.includes(`@location(${record}) vertex_record`);
				const given = [...(vertex.buffers ?? [])].some((buffer) =>
					[...(buffer?.attributes ?? [])].some((each) => each.shaderLocation === record),
				);
				checked++;
				if (reads !== given) wrong.push(`${label}: ${name}`);
			}
		}
		expect(checked).toBeGreaterThan(0);
		expect(wrong).toEqual([]);
	});

	it('lets a shader module go once its last pipeline is built', () => {
		let made = 0;
		const device = {
			...fakeDevice(),
			createShaderModule: () => ({ module: ++made }),
		} as unknown as GPUDevice;
		const pipelines = new Pipelines(device, deviceShaders());
		const id = G.TEMPLATE_INSTANCED_STANDARD_MAPS;
		expect(pipelines.liveModules).toBe(0);
		const first = renderDescriptor(pipelines, id, 0);
		const second = renderDescriptor(pipelines, id, 0);
		// One module for the vertex stage's part of the shader, and one for the pixel stage's.
		expect(made).toBe(2);
		expect(pipelines.liveModules).toBe(2);
		pipelines.release(first);
		expect(pipelines.liveModules).toBe(2);
		pipelines.release(first);
		expect(pipelines.liveModules).toBe(2);
		pipelines.release(second);
		expect(pipelines.liveModules).toBe(0);
		// A pipeline built after that makes its modules again.
		renderDescriptor(pipelines, id, 0);
		expect(made).toBe(4);
		expect(pipelines.liveModules).toBe(2);
	});

	it('shares the module of a stage whose part of the shader is equal in two builds', () => {
		const sources: string[] = [];
		const device = {
			...fakeDevice(),
			createShaderModule: ({ code }: GPUShaderModuleDescriptor) => ({ at: sources.push(code) }),
		} as unknown as GPUDevice;
		const pipelines = new Pipelines(device, deviceShaders());
		const build = (permutation: number, lift: string) => ({
			permutation,
			wgsl: {
				source: `@vertex\nfn vs() -> @builtin(position) vec4<f32> {\n    return vec4(${lift});\n}\n\n@fragment\nfn fs() -> @location(0) vec4<f32> {\n    return vec4(1f);\n}\n`,
				pipelines: { main: { vertex: 'vs', fragment: 'fs' } },
			},
			glsl: null,
		});
		const template = pipelines.template(G.TEMPLATE_INSTANCED_LIT);
		if (!template) throw new Error('no mesh template');
		const id = 200;
		pipelines.defineTemplate(id, {
			...template,
			shader: { plain: build(0, '0f'), skinned: build(G.PERMUTATION_SKIN, '1f') },
		});
		const plain = renderDescriptor(pipelines, id, 0);
		const skinned = renderDescriptor(pipelines, id, G.PERMUTATION_SKIN);
		expect(sources).toHaveLength(3);
		expect(skinned.fragment?.module).toBe(plain.fragment?.module as GPUShaderModule);
		expect(skinned.vertex.module).not.toBe(plain.vertex.module);
		pipelines.release(plain);
		expect(pipelines.liveModules).toBe(2);
		pipelines.release(skinned);
		expect(pipelines.liveModules).toBe(0);
	});

	it('prepares the modules that a shader’s pipelines take, without the lighting that a page leaves out', () => {
		const sources: string[] = [];
		const device = {
			...fakeDevice(),
			createShaderModule: ({ code }: GPUShaderModuleDescriptor) => ({ at: sources.push(code) }),
		} as unknown as GPUDevice;
		const pipelines = new Pipelines(device, deviceShaders(), undefined, LEFT_OUT_PARTS);
		const id = G.TEMPLATE_INSTANCED_LIT;
		const shorter = Object.values(pipelines.variants(id)).find(
			({ wgsl }) => wgsl && leaveOut(wgsl.source, LEFT_OUT_PARTS) !== wgsl.source,
		);
		if (!shorter?.wgsl) throw new Error('no build with lighting that a page can leave out');
		const { permutation, wgsl } = shorter;
		pipelines.prepareModule('lit', wgsl);
		const partsOf = (text: string) =>
			Object.values(wgsl.pipelines)
				.flatMap(({ vertex, fragment }) => [vertex, fragment])
				.map((entry) => entryPart(text, entry));
		const taken = [...sources];
		expect(new Set(taken)).toEqual(new Set(partsOf(leaveOut(wgsl.source, LEFT_OUT_PARTS))));
		expect(new Set(taken)).not.toEqual(new Set(partsOf(wgsl.source)));
		renderDescriptor(pipelines, id, permutation);
		expect(sources).toEqual(taken);
	});

	it('reads the maps of the scene by the canvas’s pixels under the temporal upscale, and never a light’s', () => {
		const drawn = (share: number) => {
			const device = {
				...fakeDevice(),
				createShaderModule: ({ code }: GPUShaderModuleDescriptor) => ({ code }),
			} as unknown as GPUDevice;
			const pipelines = new Pipelines(device, deviceShaders());
			pipelines.pixelShare = share;
			const template = pipelines.template(G.TEMPLATE_INSTANCED_LIT);
			if (!template) throw new Error('no mesh template');
			const id = 200;
			const build = (permutation: number) => ({
				permutation,
				wgsl: {
					source:
						'@group(0) @binding(0) var t: texture_2d<f32>;\n@group(0) @binding(1) var s: sampler;\n\n@vertex\nfn vs() -> @builtin(position) vec4<f32> {\n    return vec4(0f);\n}\n\n@fragment\nfn fs(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {\n    return textureSample(t, s, uv);\n}\n',
					pipelines: { main: { vertex: 'vs', fragment: 'fs' } },
				},
				glsl: null,
			});
			pipelines.defineTemplate(id, {
				...template,
				shader: { plain: build(0), caster: build(G.PERMUTATION_CASTER) },
			});
			const fragment = (template: number, permutation: number) => {
				const module = renderDescriptor(pipelines, template, permutation).fragment?.module;
				if (!module) throw new Error('no fragment module');
				return (module as unknown as { code: string }).code;
			};
			return {
				scene: fragment(id, 0),
				caster: fragment(id, G.PERMUTATION_CASTER),
				last: fragment(G.TEMPLATE_FINAL, 0),
			};
		};
		const plain = drawn(1);
		const upscaled = drawn(0.5);
		expect(plain.scene).toContain('return textureSample(t, s, uv);');
		expect(upscaled.scene).toContain('return textureSampleBias(t, s, uv, -1.0000);');
		expect(upscaled.caster).toBe(plain.caster);
		expect(upscaled.last).toBe(plain.last);
	});

	it('never reuse one template’s pipeline layout for another template’s build', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		// The final pass makes its layout as the engine starts, before any material's build.
		const last = layoutOf(renderDescriptor(pipelines, G.TEMPLATE_FINAL, 0));
		const relief = G.PERMUTATION_DISPLACEMENT | G.PERMUTATION_PARALLAX;
		const descriptor = renderDescriptor(pipelines, G.TEMPLATE_INSTANCED_STANDARD_MAPS, relief);
		const layout = layoutOf(descriptor);
		expect(layout).not.toBe(last);
		const groups = [...layout.bindGroupLayouts] as unknown as GPUBindGroupLayoutDescriptor[];
		expect(groups.map((group) => group.label)).toEqual([
			'frame with parallax',
			'material maps with parallax',
		]);
		const entries = groups.flatMap((group) => [...group.entries]);
		expect(stageCounts(entries, STAGES.fragment).sampledTextures).toBe(16);
	});

	it('give a depth-reading material with maps a maps group with one slot fewer', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const id = G.TEMPLATE_CUSTOM_FIRST + 7;
		pipelines.defineCustom(id, {
			...custom(undefined, G.SIZE_MAP_SLOTS - 1, 0),
			sceneDepth: true,
		});
		const layout = layoutOf(renderDescriptor(pipelines, id, 0));
		const groups = [...layout.bindGroupLayouts] as unknown as GPUBindGroupLayoutDescriptor[];
		expect(groups.map((group) => group.label)).toEqual([
			'frame',
			'material maps with scene depth',
			'material scene depth',
		]);
		const maps = groups[1];
		const bindings = [...(maps?.entries ?? [])].map((entry) => entry.binding);
		// The shader numbers its own textures from the first binding and their samplers from the
		// slot count, so the group keeps those numbers and leaves the last slot's pair out.
		expect(bindings).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14]);
		const entries = groups.flatMap((group) => [...group.entries]);
		expect(stageCounts(entries, STAGES.fragment).sampledTextures).toBe(16);
	});

	it('keep custom materials and effects with textures within the default limits', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const found: string[] = [];
		for (const id of defineEveryCustomKind(pipelines)) found.push(...templateFaults(pipelines, id));
		expect(found).toEqual([]);
	});

	it('keeps a masked custom prepass on its coverage build rather than the mask build', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const id = G.TEMPLATE_CUSTOM_FIRST + 11;
		const bits = G.PERMUTATION_ALPHA_MASK | G.PERMUTATION_PREPASS;
		pipelines.defineCustom(id, { ...custom(undefined, 0, bits), coverage: true, alpha: true });
		const render = (permutation: number) =>
			pipelines.render(id, permutation, 'r8unorm', 'depth32float', 1, 0, G.VERTEX_ALL, 0, 0);
		// A masked pair keeps the fragment that discards the hole, and writes the surface term there,
		// rather than the mask build that would write depth and a share through the hole.
		expect(render(G.PERMUTATION_PREPASS | G.PERMUTATION_ALPHA_MASK).fragment?.entryPoint).toBe(
			'fs',
		);
		// A prepass with no mask takes the template's mask build at this color.
		expect(render(G.PERMUTATION_PREPASS).fragment?.entryPoint).toBe('fs_mask');
	});

	it('cuts masked surfaces that scatter light through the mask build, as other surfaces', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const masked = G.PERMUTATION_PREPASS | G.PERMUTATION_ALPHA_MASK;
		for (const id of [
			G.TEMPLATE_INSTANCED_LIT,
			G.TEMPLATE_INSTANCED_STANDARD_MAPS,
			G.TEMPLATE_INSTANCED_LIT_LOOKUP,
			G.TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
		]) {
			const { fragment } = pipelines.render(
				id,
				masked,
				'r8unorm',
				'depth32float',
				1,
				0,
				G.VERTEX_ALL,
				0,
				0,
			);
			expect(fragment?.entryPoint).toBe('fs_mask');
		}
	});

	it('draws a custom prepass from the one build that it names', () => {
		const { PERMUTATION_ALPHA_MASK: MASK, PERMUTATION_PREPASS: PREPASS } = G;
		// The engine's own shaders take no part here, so the table gets none.
		const none = new Proxy({} as DeviceShaders, { get: () => ({}) });
		const drawnFrom = (permutation: number, names: { coverage?: boolean }) => {
			const pipelines = new Pipelines(fakeDevice(), none);
			const id = G.TEMPLATE_CUSTOM_FIRST + 11;
			const shader = { ...custom(undefined, 0, MASK | PREPASS), ...names };
			pipelines.defineCustom(id, shader);
			const word = pipelines.buildWord(id, permutation);
			const only = Object.entries(shader.variants).filter(([, one]) => one.permutation === word);
			pipelines.replaceCustom(id, { ...shader, variants: Object.fromEntries(only) });
			pipelines.render(id, permutation, undefined, 'depth32float', 1, 0, G.VERTEX_ALL, 0, 0);
			return word;
		};
		expect(drawnFrom(PREPASS, {})).toBe(0);
		expect(drawnFrom(PREPASS | MASK, {})).toBe(MASK);
		expect(drawnFrom(PREPASS | MASK, { coverage: true })).toBe(PREPASS | MASK);
		expect(drawnFrom(MASK, { coverage: true })).toBe(MASK);
	});

	it('keep the compute pipelines within the default limits', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const found: string[] = [];
		for (const id of COMPUTE_TEMPLATES) {
			const descriptor = pipelines.compute(id, 0);
			for (const fault of faults(layoutOf(descriptor), 0))
				found.push(`${descriptor.label}: ${fault}`);
		}
		expect(found).toEqual([]);
	});

	// Compatibility mode runs the exposure histogram from Medium up, and a page can turn GPU
	// occlusion culling on there, so every compute workgroup must fit its invocations, which are
	// half as many as full WebGPU's.
	it("keep every compute workgroup within compatibility mode's invocations", () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const found: string[] = [];
		for (const id of COMPUTE_TEMPLATES) {
			const descriptor = pipelines.compute(id, 0);
			const code = (descriptor.compute.module as unknown as { code: string }).code;
			const sizes = workgroupSizes(code);
			if (sizes.length === 0) found.push(`${descriptor.label}: no workgroup size found`);
			for (const size of sizes)
				if (!(size <= COMPAT_WORKGROUP_INVOCATIONS))
					found.push(`${descriptor.label}: a workgroup of ${size} invocations`);
		}
		expect(found).toEqual([]);
	});

	it('build an add-on compute pass from its own shader, within the default limits', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const id = G.TEMPLATE_CUSTOM_FIRST + 2;
		const source = '@compute @workgroup_size(8, 8) fn main() {}';
		const shader = {
			kind: 'compute',
			variants: { main: { permutation: 0, wgsl: { source, pipelines: {} }, glsl: null } },
			locations: [],
			textures: 0,
		} as unknown as CustomShader;
		pipelines.defineCustom(id, shader);
		expect(pipelines.has(id)).toBe(true);
		const descriptor = pipelines.compute(id, G.FORMAT_RGBA16_FLOAT);
		expect(descriptor.compute?.entryPoint).toBe('main');
		const groups = [...layoutOf(descriptor).bindGroupLayouts] as unknown as {
			label: string;
		}[];
		// The pass samples no textures, so its pipeline takes group 0 alone: a group that nothing
		// binds fails its dispatch.
		expect(groups.map((group) => group.label)).toEqual(['compute rgba16float']);
		expect(faults(layoutOf(descriptor), 0)).toEqual([]);
		// A pass that fills an instance draw's count word and rows takes the buffers' layout: the
		// format code 0 names it, and the pass's two storage buffers stay within the limits.
		const buffers = pipelines.compute(id, 0);
		expect(faults(layoutOf(buffers), 0)).toEqual([]);
	});

	it('give an add-on compute pass with maps the maps layout at group 1', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const id = G.TEMPLATE_CUSTOM_FIRST + 3;
		const source = '@compute @workgroup_size(8, 8) fn main() {}';
		const shader = {
			kind: 'compute',
			variants: { main: { permutation: 0, wgsl: { source, pipelines: {} }, glsl: null } },
			locations: [],
			textures: 1,
		} as unknown as CustomShader;
		pipelines.defineCustom(id, shader);
		const descriptor = pipelines.compute(id, G.FORMAT_RGBA16_FLOAT | COMPUTE_MAPS_BIT);
		const groups = [...layoutOf(descriptor).bindGroupLayouts] as unknown as {
			label: string;
		}[];
		expect(groups.map((group) => group.label)).toEqual(['compute rgba16float', 'material maps']);
		expect(faults(layoutOf(descriptor), 0)).toEqual([]);
	});

	it('give a decal with maps a frame group without the probe grid', () => {
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const layout = layoutOf(renderDescriptor(pipelines, G.TEMPLATE_DECAL_MAPS, 0));
		const groups = [...layout.bindGroupLayouts] as unknown as GPUBindGroupLayoutDescriptor[];
		const frame = groups[0];
		const bindings = [...(frame?.entries ?? [])].map((entry) => entry.binding);
		expect(frame?.label).toBe('decal frame');
		expect(bindings).not.toContain(10);
		// The reflections' lit code reads the copy of the opaque color in every lit build.
		expect(bindings).toContain(15);
		const entries = groups.flatMap((group) => [...group.entries]);
		expect(stageCounts(entries, STAGES.fragment).sampledTextures).toBe(16);
	});
});

/**
 * The templates that only the WebGPU backend registers, each with why the WebGL2 path makes none:
 * it keeps a copy of one sample of a multisampled depth target and reads that, or it copies no
 * view's image. A feature that registers a template on one path only names it here.
 */
const WEBGPU_ONLY: readonly (readonly [number, string])[] = [
	[G.TEMPLATE_AO_DEPTH_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_VIEW_COPY, 'only WebGPU copies a view’s image'],
	[G.TEMPLATE_DOF_SETUP_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_DOF_COMPOSITE_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_PARTICLE_DEPTH_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_FOG_APPLY_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_SUBSURFACE_COMPOSITE_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_TAA_RESOLVE_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[G.TEMPLATE_MOTION_BLUR_SETUP_MS, 'WebGL2 reads one sample of the depth through a copy'],
	[
		G.TEMPLATE_SUN_REACH,
		'WebGL2 searches the sun’s shadow map without a map of its highest casters',
	],
	[G.TEMPLATE_UPSCALE_CONVERT, 'only WebGPU draws the temporal upscale'],
	[G.TEMPLATE_UPSCALE_TEMPORAL, 'only WebGPU draws the temporal upscale'],
];

/** The template ids that a backend registers, below the id where custom materials start. */
function templateIds(has: (id: number) => boolean): Set<number> {
	const ids = new Set<number>();
	for (let id = 0; id < G.TEMPLATE_CUSTOM_FIRST; id++) if (has(id)) ids.add(id);
	return ids;
}

/**
 * A vertex format with every attribute, each one that a shader reads as floats kept as plain 16-bit
 * integers where its location allows them, so a pipeline scales each such location back.
 */
function plainVertexFormat(): number {
	let format = G.VERTEX_ALL;
	for (const [, , shift, types, integer] of G.VERTEX_ATTRIBUTES) {
		const plain = types.indexOf(G.VERTEX_TYPE_UINT16);
		if (integer || plain < 0) continue;
		const width = 32 - Math.clz32(types.length - 1);
		format = ((format & ~(((1 << width) - 1) << shift)) | (plain << shift)) >>> 0;
	}
	return format;
}

/** The override values of each stage of `descriptor` that the stage's entry point never reads. */
function unreadValues(
	descriptor: GPURenderPipelineDescriptor | GPUComputePipelineDescriptor,
	source: string,
	parts: readonly LeftOutPart[],
): string[] {
	const text = leaveOut(source, parts);
	const stages: [string, GPUProgrammableStage | undefined][] =
		'compute' in descriptor
			? [['compute', descriptor.compute]]
			: [
					['vertex', descriptor.vertex],
					['fragment', descriptor.fragment ?? undefined],
				];
	const unread: string[] = [];
	for (const [stage, programmable] of stages) {
		const ids = Object.keys(programmable?.constants ?? {});
		if (ids.length === 0) continue;
		const read = overridesOf(entryPart(text, programmable?.entryPoint ?? ''));
		for (const id of ids)
			if (!read.has(Number(id))) unread.push(`${descriptor.label} ${stage}: ${id}`);
	}
	return unread;
}

describe('the override values of a pipeline', () => {
	// Safari refuses a pipeline whose stage gets a value for an override that the stage never reads.
	// A left-out kind only removes code, and so reads, so the builds without every kind meet each
	// kind's cut, and those of the shaders that serve two kinds too.
	for (const parts of [[], LEFT_OUT_PARTS] as const)
		it(
			`go only to the stages that read them, in every build${parts.length ? ' without any lighting that a page can leave out' : ''}`,
			() => {
				const pipelines = new Pipelines(fakeDevice(), deviceShaders(), undefined, parts);
				pipelines.floatSkinnedDirections = true;
				const format = plainVertexFormat();
				const unread: string[] = [];
				let given = 0;
				for (const id of renderTemplates(pipelines))
					for (const { permutation, wgsl } of Object.values(pipelines.variants(id))) {
						if (!wgsl) continue;
						const descriptor = renderDescriptor(pipelines, id, permutation, format);
						if (descriptor.vertex.constants) given++;
						unread.push(...unreadValues(descriptor, wgsl.source, parts));
					}
				for (const { permutation, wgsl } of Object.values(SHADERS.skin ?? {})) {
					if (!wgsl) continue;
					const descriptor = pipelines.compute(G.TEMPLATE_SKIN, permutation);
					if (descriptor.compute.constants) given++;
					unread.push(...unreadValues(descriptor, wgsl.source, parts));
				}
				expect(given).toBeGreaterThan(0);
				expect(unread).toEqual([]);
			},
			scaledBudget(120_000),
		);

	it(
		'come from the text that their stage compiles, which is cut once',
		() => {
			const cuts = spyOn(parts, 'entryPart');
			let modules = 0;
			const device = {
				...fakeDevice(),
				createShaderModule: () => {
					modules++;
					return {};
				},
			} as unknown as GPUDevice;
			const pipelines = new Pipelines(device, deviceShaders(), undefined, LEFT_OUT_PARTS);
			pipelines.floatSkinnedDirections = true;
			const format = plainVertexFormat();
			let scanned = 0;
			try {
				for (const id of renderTemplates(pipelines)) {
					const built = Object.values(pipelines.variants(id)).find(({ wgsl }) => wgsl);
					if (!built) continue;
					if (renderDescriptor(pipelines, id, built.permutation, format).vertex.constants)
						scanned++;
					// A second pipeline of the same shader reuses its module and its scan.
					renderDescriptor(pipelines, id, built.permutation, format);
				}
				for (const { permutation, wgsl } of Object.values(SHADERS.skin ?? {}))
					if (wgsl && pipelines.compute(G.TEMPLATE_SKIN, permutation).compute.constants) scanned++;
				expect(scanned).toBeGreaterThan(0);
				expect(modules).toBeGreaterThan(0);
				const asked = cuts.mock.calls.map(([source, entry]) => `${entry} ${source}`);
				expect(asked.length).toBeGreaterThan(0);
				expect(new Set(asked).size).toBe(asked.length);
			} finally {
				cuts.mockRestore();
			}
		},
		scaledBudget(60_000),
	);

	it("keeps a value from a custom material's vertex stage that does not read it", () => {
		const source = [
			'@id(1000) override position_scale: f32 = 1.0;',
			'@id(1002) override uv_scale: f32 = 1.0;',
			'fn mesh_uv(uv: vec2f) -> vec2f { return uv * uv_scale; }',
			'@vertex fn vs(@location(0) p: vec3f) -> @builtin(position) vec4f { return vec4f(p * position_scale, 1.0); }',
			'@fragment fn fs() -> @location(0) vec4f { return vec4f(mesh_uv(vec2f()), 0.0, 1.0); }',
		].join('\n');
		const pipelines = new Pipelines(fakeDevice(), deviceShaders());
		const id = G.TEMPLATE_CUSTOM_FIRST;
		const shader = custom(undefined, 0, 0);
		const [build] = Object.values(shader.variants);
		pipelines.defineCustom(id, {
			...shader,
			variants: {
				only: { ...build, wgsl: { ...build?.wgsl, source } },
			} as unknown as ShaderVariants,
		});
		const descriptor = renderDescriptor(pipelines, id, 0, plainVertexFormat());
		expect(descriptor.vertex.constants).toEqual({ 1000: 65535 });
		expect(descriptor.fragment?.constants).toBeUndefined();
	});
});

describe('the two backends’ render templates', () => {
	it('cover the same ids, less the ones that only one path can make', () => {
		const shaders = deviceShaders();
		const pipelines = new Pipelines(fakeDevice(), shaders);
		const webgpu = templateIds((id) => pipelines.has(id));
		const glsl = engineTemplates(shaders);
		const webgl2 = templateIds((id) => glsl[id] !== undefined);
		const only = (from: Set<number>, not: Set<number>) =>
			[...from].filter((id) => !not.has(id)).sort((a, b) => a - b);
		expect(only(webgl2, webgpu)).toEqual([]);
		// Every id that only WebGPU has names the reason the WebGL2 path needs none: the test fails
		// on a new one-sided template until someone records why.
		const reasons = new Map(WEBGPU_ONLY);
		expect(only(webgpu, webgl2).map((id) => [id, reasons.get(id)])).toEqual(
			WEBGPU_ONLY.map(([id, why]) => [id, why]),
		);
	});
});

/**
 * Compatibility mode's defaults for the storage bindings of each stage, which a device that asks
 * for no higher limit gets: none in the vertex stage, and 4 of each kind in the fragment stage.
 */
const COMPAT_STAGE_STORAGE = {
	vertex: { storageBuffers: 0, storageTextures: 0 },
	fragment: { storageBuffers: 4, storageTextures: 4 },
} as const;

/**
 * The storage bindings of each stage of render template `id`'s builds that compatibility mode can
 * run, past that mode's defaults, by build and stage. The builds that read their instances by index
 * run on core WebGPU alone (`coreDevice` in `page/limits.ts`), so the check leaves them out.
 */
function compatStorageFaults(pipelines: Pipelines, id: number): string[] {
	const found: string[] = [];
	for (const { permutation, wgsl } of Object.values(pipelines.variants(id))) {
		if (!wgsl || permutation & G.PERMUTATION_INSTANCE_INDEX) continue;
		const descriptor = renderDescriptor(pipelines, id, permutation);
		const groups = [
			...layoutOf(descriptor).bindGroupLayouts,
		] as unknown as GPUBindGroupLayoutDescriptor[];
		const entries = groups.flatMap((group) => [...group.entries]);
		for (const [stage, limits] of Object.entries(COMPAT_STAGE_STORAGE)) {
			const counts = stageCounts(entries, STAGES[stage as keyof typeof COMPAT_STAGE_STORAGE]);
			for (const [kind, limit] of Object.entries(limits)) {
				const count = counts[kind as keyof typeof limits];
				if (count > limit)
					found.push(
						`${descriptor.label} (permutation ${permutation}): ${stage} ${kind}: ${count} of ${limit}`,
					);
			}
		}
	}
	return found;
}

describe('the storage bindings per stage in compatibility mode', () => {
	// The device requests no per-stage storage limit, so compatibility mode's defaults hold: a
	// storage read in a vertex shader fails the pipeline's layout there, as Chrome validates it.
	// The instance-index builds read 3 storage buffers in the vertex stage, and only core WebGPU
	// runs them, which `limits.test.ts` checks.
	it(
		"keep every build that compatibility mode runs within that mode's defaults",
		() => {
			const pipelines = new Pipelines(fakeDevice(), deviceShaders());
			const ids = [...renderTemplates(pipelines), ...defineEveryCustomKind(pipelines)];
			expect(ids.flatMap((id) => compatStorageFaults(pipelines, id))).toEqual([]);
		},
		scaledBudget(120_000),
	);
});
