// Builds render programs from the parts of the generated WGSL modules that the engine cuts out for
// each entry point (gpu/webgpu/entry-part.ts), in this browser. For each program, the part of its
// vertex entry point and the part of its fragment entry point must build a pipeline together. The
// page takes the smallest and the largest build of each shader, which between them hold every
// kind of code that the shader has. With `?part=k&parts=n` it takes every build in part k of n of
// the shader modules, and with `?edges` beside it the smallest and largest build in that part. It
// also lists the modules that the cut gave back whole, as it does with a text that it cannot read
// for sure.
import { entryPart, everyShader, type ShaderVariant } from '@null3d/engine/internal';
import { noteDownloads, progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const part = Number(params.get('part') ?? 1);
const parts = Number(params.get('parts') ?? 1);
const every = params.has('parts') && !params.has('edges');

/** How many programs build at once, so the browser compiles on several threads. */
const AT_ONCE = 8;
/** How many programs the page builds between the steps that it notes in its trail. */
const PROGRESS_EVERY = 40;

/** What stands between an entry point's brackets, and what it answers. */
const signature = (part: string, entry: string) => {
	const found = new RegExp(`fn ${entry}\\(([\\s\\S]*?)\\)(?: -> ([^{]+?))? \\{\\n`).exec(part);
	if (!found) throw new Error(`the part of ${entry} has no entry point`);
	return { takes: found[1] ?? '', gives: found[2] ?? '' };
};

/** The location and the type of each value in `text`, with those of the structs that it names. */
function located(part: string, text: string): { location: number; type: string }[] {
	const own = Array.from(
		text.matchAll(/@location\((\d+)\)(?: @\w+(?:\([^)]*\))?)* (?:\w+: )?([\w<>]+)/g),
		(found) => ({ location: Number(found[1]), type: found[2] as string }),
	);
	const structs = Array.from(text.matchAll(/(?:^|: )([A-Z]\w*)/g), (found) => found[1]);
	return own.concat(
		structs.flatMap((name) => {
			const body = new RegExp(`struct ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(part)?.[1];
			return body === undefined ? [] : located('', body);
		}),
	);
}

/** The number of components of a WGSL type, and what each holds. */
function shape(type: string): { size: number; holds: 'float' | 'uint' | 'sint' } {
	const size = Number(/^vec(\d)/.exec(type)?.[1] ?? 1);
	const holds = /u32|^vec\du/.test(type) ? 'uint' : /i32|^vec\di/.test(type) ? 'sint' : 'float';
	return { size, holds };
}

/** The descriptor of a pipeline of two modules, whose layout follows from their code. */
function described(
	vertex: { module: GPUShaderModule; part: string; entry: string },
	fragment: { module: GPUShaderModule; part: string; entry: string },
): GPURenderPipelineDescriptor {
	const attributes = located(vertex.part, signature(vertex.part, vertex.entry).takes).map(
		({ location, type }) => {
			const { size, holds } = shape(type);
			return {
				shaderLocation: location,
				offset: 0,
				format: `${holds}32${size > 1 ? `x${size}` : ''}` as GPUVertexFormat,
			};
		},
	);
	const targets: GPUColorTargetState[] = [];
	for (const { location, type } of located(
		fragment.part,
		signature(fragment.part, fragment.entry).gives,
	)) {
		const { size, holds } = shape(type);
		const channels = size === 1 ? 'r' : size === 2 ? 'rg' : 'rgba';
		targets[location] = {
			format: `${channels}${holds === 'float' ? '16' : '32'}${holds}` as GPUTextureFormat,
		};
	}
	return {
		layout: 'auto',
		vertex: {
			module: vertex.module,
			entryPoint: vertex.entry,
			buffers: attributes.length > 0 ? [{ arrayStride: 16, attributes }] : [],
		},
		fragment: { module: fragment.module, entryPoint: fragment.entry, targets },
		depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
	};
}

/** The builds of one shader that the page checks. */
function picked(variants: Readonly<Record<string, ShaderVariant>>): [string, ShaderVariant][] {
	const builds = Object.entries(variants)
		.filter(([, { wgsl }]) => wgsl && Object.keys(wgsl.pipelines).length > 0)
		.sort(([, a], [, b]) => (a.wgsl?.source.length ?? 0) - (b.wgsl?.source.length ?? 0));
	return every ? builds : builds.filter((_, k) => k === 0 || k === builds.length - 1);
}

run('shader-parts', async () => {
	const adapter = await navigator.gpu?.requestAdapter();
	if (!adapter) return { webgpu: false, programs: 0, modules: 0, whole: [], failures: [] };
	const f16 = adapter.features.has('shader-f16');
	const limits: Record<string, number> = {};
	for (const limit of ['maxStorageBuffersPerShaderStage', 'maxInterStageShaderVariables'] as const)
		limits[limit] = adapter.limits[limit];
	const device = await adapter.requestDevice({
		requiredFeatures: f16 ? ['shader-f16'] : [],
		requiredLimits: limits,
	});
	let lost: string | undefined;
	void device.lost.then(({ message }) => {
		lost = message;
	});
	const shaders = await noteDownloads(everyShader(part, parts), 'the shader modules');
	const failures: string[] = [];
	const whole: string[] = [];
	const modules = new Map<string, GPUShaderModule>();
	const programs = new Map<string, () => Promise<void>>();
	for (const [shader, variants] of Object.entries(shaders))
		for (const [variant, { wgsl }] of picked(variants)) {
			if (!wgsl || (!f16 && /^enable f16;/m.test(wgsl.source))) continue;
			for (const [pipeline, entries] of Object.entries(wgsl.pipelines)) {
				const name = `${shader}.${variant}.${pipeline}`;
				const [vertex, fragment] = [entries.vertex, entries.fragment].map((entry) => {
					const part = entryPart(wgsl.source, entry);
					if (part === wgsl.source) whole.push(`${name} ${entry}`);
					let module = modules.get(part);
					if (!module) {
						module = device.createShaderModule({ label: name, code: part });
						modules.set(part, module);
					}
					return { module, part, entry };
				}) as [Parameters<typeof described>[0], Parameters<typeof described>[1]];
				programs.set(`${vertex.part}\n${fragment.part}`, async () => {
					try {
						await device.createRenderPipelineAsync(described(vertex, fragment));
					} catch (error) {
						failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
					}
				});
			}
		}
	const waiting = [...programs.values()];
	let built = 0;
	const builder = async () => {
		for (let next = waiting.pop(); next; next = waiting.pop()) {
			await next();
			if (lost !== undefined) throw new Error(`the GPU went away after ${built} programs: ${lost}`);
			if (++built % PROGRESS_EVERY === 0) progress(`${built} of ${programs.size} programs built`);
		}
	};
	await Promise.all(Array.from({ length: AT_ONCE }, builder));
	device.destroy();
	return { webgpu: true, programs: built, modules: modules.size, whole, failures };
});
