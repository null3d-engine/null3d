// The rows of the engine's templates (`templates.ts`) agree with what other files say of them: the
// template constants and the bind group layouts that Rust's mock backend holds every draw to
// (`drawlist::groups`), and the shader manifest's pipelines and targets. Both backends then build
// every row that they draw, and skip a refused program's draws for the same ones. The shaders are
// stand-ins, so the test holds none of the generated set.

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as G from '../generated/gpu';
import type { DeviceShaders } from '../generated/shaders';
import type { CustomShader } from '../shared/images';
import { DEBUG_TEMPLATES, ENGINE_TEMPLATES, type TemplateRow } from './templates';
import { customTemplate, engineTemplates } from './webgl2/programs';
import { Pipelines } from './webgpu/pipelines';
import { WEBGPU_TEMPLATES } from './webgpu/templates';

const scope = globalThis as Record<string, unknown>;
beforeAll(() => {
	scope.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
});
afterAll(() => {
	delete scope.GPUShaderStage;
});

const constants = G as unknown as Record<string, number>;

/** The ids of a group of the draw list's constants, by name without the group's prefix. */
function idsOf(prefix: string): Map<string, number> {
	return new Map(
		Object.entries(constants)
			.filter(([name]) => name.startsWith(prefix))
			.map(([name, id]) => [name.slice(prefix.length), id]),
	);
}

/** Every engine template's id, with its name in the Rust table. */
const TEMPLATES = [...idsOf('TEMPLATE_')].filter(([name]) => name !== 'CUSTOM_FIRST');

/** Every shader of a device, each with one build that holds every pipeline. */
const shaders = new Proxy({} as DeviceShaders, {
	get(_, name) {
		if (typeof name !== 'string') return undefined;
		const pipelines = new Proxy({}, { get: () => ({ vertex: 'vs', fragment: 'fs' }) });
		return { only: { permutation: 0, wgsl: { source: name, pipelines }, glsl: null } };
	},
});

/** WebGPU's pipelines on a device whose layouts are their descriptors. */
function pipelinesOf(): Pipelines {
	return new Pipelines(
		{
			createBindGroupLayout: (descriptor: GPUBindGroupLayoutDescriptor) => descriptor,
			createPipelineLayout: (descriptor: GPUPipelineLayoutDescriptor) => descriptor,
			createShaderModule: () => ({}),
		} as unknown as GPUDevice,
		shaders,
	);
}

/** The layouts that a build of a template may bind, by name: a list for each group index. */
type Groups = string[][];

/** Reads `drawlist::groups::TABLE` from the Rust source: each template's name and its groups. */
function rustTable(): Map<string, Groups> {
	const url = new URL('../../../../crates/null3d-gpu/src/drawlist.rs', import.meta.url);
	const source = readFileSync(url, 'utf8');
	const start = source.indexOf('pub mod groups {');
	const module = source.slice(start, source.indexOf('pub fn of(', start)).replace(/\/\/.*$/gm, '');
	const read = new Map<string, unknown>();
	for (const [, name = '', value = ''] of module.matchAll(/const (\w+): [^=]*= (&\[[^;]*\]);/g)) {
		const json = value
			.replace(/own!\(([^)]*)\)/g, '[[$1]]')
			.replace(/\b(?:layout|template)::(\w+)/g, '"$1"')
			.replace(/[&\s]/g, '')
			.replace(/\(/g, '[')
			.replace(/\)/g, ']')
			// An earlier constant, or one group of it.
			.replace(/(?<!")\b([A-Z][A-Z_]+)\b(?!")(?:\[(\d)\])?/g, (_, other: string, at?: string) => {
				const groups = read.get(other) as Groups;
				return JSON.stringify(at === undefined ? groups : groups[Number(at)]);
			})
			.replace(/,\]/g, ']');
		read.set(name, JSON.parse(json));
	}
	return new Map(read.get('TABLE') as [string, Groups][]);
}

/** A shader of the manifest: its render pipelines, and the targets of its builds. */
interface ManifestShader {
	readonly pipelines?: Readonly<Record<string, unknown>>;
	readonly variants: Readonly<Record<string, { readonly targets: readonly string[] }>>;
}

/** The manifest's shaders, by name. */
function manifestShaders(): Readonly<Record<string, ManifestShader>> {
	const url = new URL('../../../../crates/null3d-shaders/shaders.toml', import.meta.url);
	const manifest = Bun.TOML.parse(readFileSync(url, 'utf8'));
	return (manifest as { shaders: Record<string, ManifestShader> }).shaders;
}

const ROWS: readonly (TemplateRow & { readonly shader: string; readonly pipeline?: string })[] = [
	...ENGINE_TEMPLATES,
	...WEBGPU_TEMPLATES,
	...DEBUG_TEMPLATES,
];

/** The rows that only WebGPU draws. */
const WEBGPU_ONLY = new Set<unknown>(WEBGPU_TEMPLATES);

describe('the rows of the templates', () => {
	it('name each render template once, and no compute template', () => {
		const pipelines = pipelinesOf();
		const names = new Map(TEMPLATES.map(([name, id]) => [id, name]));
		const rows = ROWS.map((row) => names.get(row.template) ?? `${row.template}`);
		expect(new Set(rows).size).toBe(rows.length);
		expect(new Set(ROWS.map((row) => row.label)).size).toBe(rows.length);
		// A template without a row is one that the WebGPU backend builds a compute pipeline of.
		const compute = TEMPLATES.filter(([name]) => !rows.includes(name));
		for (const [, id] of compute) expect(() => pipelines.compute(id, 0)).not.toThrow();
		expect(compute.map(([name]) => name)).toContain('CULL');
	});

	it("draw with a pipeline of the manifest, on WebGL2 exactly where the shader's builds have GLSL", () => {
		const manifest = manifestShaders();
		const wrong: string[] = [];
		for (const row of ROWS) {
			const { label, shader, pipeline = 'main' } = row;
			const entry = manifest[shader];
			if (!entry?.pipelines?.[pipeline]) wrong.push(`${label}: ${shader} has no ${pipeline}`);
			const targets = Object.values(entry?.variants ?? {}).flatMap((variant) => variant.targets);
			if (!targets.includes('wgsl')) wrong.push(`${label}: ${shader} has no WGSL build`);
			if (targets.includes('glsl') === WEBGPU_ONLY.has(row))
				wrong.push(`${label}: it stands in the wrong list for the targets ${targets}`);
		}
		expect(wrong).toEqual([]);
	});

	it('make a template on WebGPU for each row, and on WebGL2 for each that it draws', () => {
		const pipelines = pipelinesOf();
		const webgl2 = engineTemplates(shaders);
		for (const row of ROWS) {
			expect(pipelines.template(row.template)).toMatchObject({ label: row.label });
			expect(webgl2[row.template] !== undefined).toBe(!WEBGPU_ONLY.has(row));
		}
	});

	it("allow, in Rust's mock backend, the bind group layouts that WebGPU's pipelines have", () => {
		const table = rustTable();
		const pipelines = pipelinesOf();
		const ids = idsOf('LAYOUT_');
		const nameOf = new Map([...ids].map(([name, id]) => [id, name]));
		const wrong: string[] = [];
		for (const [name, id] of TEMPLATES) {
			const allowed = table.get(name);
			const check = (index: number, layout: string | undefined, allows: boolean | undefined) => {
				if (!allows)
					wrong.push(`${name}: group ${index} is ${layout}, and Rust allows ${allowed?.[index]}`);
			};
			const render = pipelines.template(id);
			if (render) {
				for (const groups of [render.layouts, render.multisampledLayouts ?? []])
					groups.forEach((layout, index) => {
						const bound = nameOf.get(layout) as string;
						check(index, bound, allowed?.[index]?.includes(bound));
					});
				continue;
			}
			// A compute pipeline gives its layouts themselves, not their ids.
			const { bindGroupLayouts } = pipelines.compute(id, 0)
				.layout as unknown as GPUPipelineLayoutDescriptor;
			[...bindGroupLayouts].forEach((layout, index) => {
				const same = (other: string) => pipelines.layout(ids.get(other) as number) === layout;
				check(index, layout?.label, allowed?.[index]?.some(same));
			});
		}
		expect(wrong).toEqual([]);
		expect([...table.keys()].sort()).toEqual(TEMPLATES.map(([name]) => name).sort());
	});

	it('skip a refused program on WebGL2 for each template that skips its draws on WebGPU', () => {
		const pipelines = pipelinesOf();
		const webgl2 = engineTemplates(shaders);
		const both = TEMPLATES.filter(([, id]) => webgl2[id] && pipelines.has(id));
		const skipping = both.filter(([, id]) => webgl2[id]?.skipsRefused).map(([name]) => name);
		const expected = both.filter(([, id]) => pipelines.skipsRefused(id)).map(([name]) => name);
		expect(expected).toContain('SHADOW_DEPTH');
		expect(expected).toContain('PARTICLE');
		expect(skipping).toEqual(expected);
	});

	it("skip a refused program of a custom material, and not of a pass's shader", () => {
		const shader: CustomShader = { variants: {}, locations: [], textures: 0 };
		expect(customTemplate(shader).skipsRefused).toBe(true);
		expect(customTemplate({ ...shader, kind: 'effect' }).skipsRefused).toBeUndefined();
	});
});
