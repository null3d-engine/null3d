// Rewrites the texture reads of a record's shaders so that the shader itself blends two mip levels.
// Each read asks the sampler for whole levels alone, which a GPU that shortens its own blend still
// reads correctly. The result is a diagnostic record: it shows what a picture would be with even
// blending, and no run can pass by it.
//
//   node bench/native-h2/creek-frame/web/blended-reads.mjs --from <record> --out <folder> [--ramp <from>,<to>]
//
// --ramp blends only over that part of the way between two levels, as a GPU that shortens its
// blend does. It shows what the fault alone does to a picture on a GPU that does not have it.

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256 } from '../../runner/lib/util.mjs';
import { countCalls } from './counts.mjs';
import { option } from './page.mjs';

/** The arguments of the call whose opening bracket is at `open`, and the place after its end. */
function callArguments(code, open) {
	const parts = [];
	let depth = 0;
	let from = open + 1;
	for (let at = open; at < code.length; at++) {
		const letter = code[at];
		if (letter === '(' || letter === '[') depth++;
		else if (letter === ')' || letter === ']') depth--;
		if ((letter === ',' && depth === 1) || depth === 0) {
			parts.push(code.slice(from, at).trim());
			from = at + 1;
		}
		if (depth === 0) return { parts, end: at + 1 };
	}
	throw new Error('a call in a shader has no end');
}

/**
 * The function that reads one texture with derivatives. It works out the level of detail as the
 * WebGPU specification describes, scales the derivatives to the whole level below and above, and
 * mixes the two reads. The scaled derivatives keep the direction of an anisotropic read.
 */
const derivativeRead = (name, map, sampler, share, anisotropy) => `
fn ${name}(uv: vec2<f32>, layer: i32, dx: vec2<f32>, dy: vec2<f32>) -> vec4<f32> {
	let size = vec2<f32>(textureDimensions(${map}));
	let across = length(dx * size);
	let down = length(dy * size);
	let longest = max(across, down);
	let texels = max(max(min(across, down), longest / ${anisotropy.toFixed(1)}), 1e-6);
	let level = log2(texels);
	let last = f32(textureNumLevels(${map}) - 1u);
	let held = clamp(level, 0.0, last);
	let near = min(floor(held), max(last - 1.0, 0.0));
	let to_near = exp2(near) / texels;
	let first = textureSampleGrad(${map}, ${sampler}, uv, layer, dx * to_near, dy * to_near);
	let second = textureSampleGrad(${map}, ${sampler}, uv, layer, dx * to_near * 2.0, dy * to_near * 2.0);
	return mix(first, second, ${share('held - near')});
}
`;

/** The function that reads one cube map at a level that the shader names. */
const levelRead = (name, map, sampler, share) => `
fn ${name}(at: vec3<f32>, level: f32) -> vec4<f32> {
	let last = f32(textureNumLevels(${map}) - 1u);
	let held = clamp(level, 0.0, last);
	let near = floor(held);
	let first = textureSampleLevel(${map}, ${sampler}, at, near);
	let second = textureSampleLevel(${map}, ${sampler}, at, min(near + 1.0, last));
	return mix(first, second, ${share('held - near')});
}
`;

/** The share of the farther level at a place between two levels: the place itself, or a ramp. */
const shareOf = (ramp) => (place) =>
	ramp ? `saturate((${place} - ${ramp[0]}) / ${ramp[1] - ramp[0]})` : place;

/**
 * A shader whose reads of mipmapped 2D arrays and cubes blend in the shader. `anisotropyOf` gives
 * the anisotropy of the sampler that a shader variable is bound to. `ramp` is the part of the way
 * between two levels over which the blend changes, and the whole way when it is left out.
 */
export function blendedReads(code, anisotropyOf = () => 1, ramp) {
	const types = new Map(
		[...code.matchAll(/var (\w+): (texture_\w+)<f32>/g)].map(([, name, type]) => [name, type]),
	);
	const added = new Map();
	const add = (make, map, sampler, ...rest) => {
		const name = `blended_${map}_${sampler}`;
		added.set(name, make(name, map, sampler, shareOf(ramp), ...rest));
		return name;
	};
	let out = '';
	let from = 0;
	for (const found of code.matchAll(/textureSample(Grad|Level)?\(/g)) {
		const { parts, end } = callArguments(code, found.index + found[0].length - 1);
		const [map, sampler, at, ...rest] = parts;
		const type = types.get(map);
		let call;
		if (type === 'texture_2d_array' && found[1] !== 'Level') {
			const [layer, dx = `dpdx(${at})`, dy = `dpdy(${at})`] = rest;
			const name = add(derivativeRead, map, sampler, anisotropyOf(sampler));
			call = `${name}(${at}, i32(${layer}), ${dx}, ${dy})`;
		} else if (type === 'texture_cube' && found[1] === 'Level')
			call = `${add(levelRead, map, sampler)}(${at}, ${rest[0]})`;
		if (!call) continue;
		out += code.slice(from, found.index) + call;
		from = end;
	}
	return { code: out + code.slice(from) + [...added.values()].join(''), reads: added.size };
}

/** The functions that a page needs to rewrite its own shaders, by name. */
export const REWRITE = { callArguments, derivativeRead, levelRead, shareOf, blendedReads };

/**
 * The operations of a record whose reads blend in the shader. A shader can serve draws whose
 * samplers differ in anisotropy. It then gets one copy for each set of values, with its own
 * pipeline, which the draws of that set use.
 */
function blendRecord(ops, ramp) {
	const byId = new Map(ops.filter((op) => typeof op[1] === 'number').map((op) => [op[1], op]));
	let last = Math.max(...byId.keys());
	const samplers = new Map();
	const samplersOf = (module) => {
		if (!samplers.has(module))
			samplers.set(module, [
				...byId
					.get(module)[2]
					.code.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var (\w+): sampler;/g),
			]);
		return samplers.get(module);
	};
	const copies = new Map();
	const added = new Map();
	const insertAfter = (id, op) => added.set(id, [...(added.get(id) ?? []), op]);
	const totals = { shaders: 0, reads: 0 };
	const moduleCopy = (module, values) => {
		const key = `${module} ${JSON.stringify(values)}`;
		if (!copies.has(key)) {
			const descriptor = byId.get(module)[2];
			const changed = blendedReads(descriptor.code, (variable) => values[variable] ?? 1, ramp);
			let copy = module;
			if (changed.reads > 0) {
				copy = ++last;
				insertAfter(module, [
					'createShaderModule',
					copy,
					{ ...descriptor, code: changed.code },
					...byId.get(module).slice(3),
				]);
				totals.shaders++;
				totals.reads += changed.reads;
			}
			copies.set(key, copy);
		}
		return copies.get(key);
	};
	const pipelineCopy = (pipeline, values) => {
		const key = `${pipeline} ${JSON.stringify(values)}`;
		if (!copies.has(key)) {
			const [name, , descriptor, ...rest] = byId.get(pipeline);
			const module = moduleCopy(descriptor.fragment.module.$, values);
			let copy = pipeline;
			if (module !== descriptor.fragment.module.$) {
				if (descriptor.layout === 'auto') throw new Error(`pipeline ${pipeline} makes its layout`);
				copy = ++last;
				const fragment = { ...descriptor.fragment, module: { $: module } };
				insertAfter(pipeline, [name, copy, { ...descriptor, fragment }, ...rest]);
			}
			copies.set(key, copy);
		}
		return copies.get(key);
	};
	const passes = new Map();
	const drawn = [];
	for (const op of ops) {
		const [name, pass] = op;
		if (name === 'beginRenderPass') passes.set(pass, { groups: [] });
		const state = passes.get(pass);
		if (state && name === 'setPipeline') {
			state.pipeline = op[2].$;
			state.current = state.pipeline;
		} else if (state && name === 'setBindGroup') state.groups[op[2]] = op[3]?.$ ?? op[3];
		else if (state && name.startsWith('draw')) {
			const module = byId.get(state.pipeline)[2].fragment?.module.$;
			const values = {};
			for (const [, group, binding, variable] of module === undefined ? [] : samplersOf(module)) {
				const entries = byId.get(state.groups[Number(group)])?.[2].entries ?? [];
				const entry = entries.find((each) => each.binding === Number(binding));
				const sampler = byId.get(entry?.resource?.$)?.[2];
				if (sampler) values[variable] = sampler.maxAnisotropy ?? 1;
			}
			const wanted = module === undefined ? state.pipeline : pipelineCopy(state.pipeline, values);
			if (wanted !== state.current) {
				drawn.push(['setPipeline', pass, { $: wanted }]);
				state.current = wanted;
			}
		}
		drawn.push(op);
	}
	const made = /^create(ShaderModule|RenderPipeline)$/;
	const whole = drawn.flatMap((op) => [op, ...((made.test(op[0]) && added.get(op[1])) || [])]);
	return { ops: whole, ...totals };
}

if (import.meta.main) {
	const from = option('--from');
	const out = resolve(option('--out'));
	const lines = readFileSync(resolve(from, 'trace.jsonl'), 'utf8').split('\n').filter(Boolean);
	const ramp = option('--ramp')?.split(',').map(Number);
	const { ops, shaders, reads } = blendRecord(
		lines.map((line) => JSON.parse(line)),
		ramp,
	);
	const trace = `${ops.map((op) => JSON.stringify(op)).join('\n')}\n`;
	const meta = JSON.parse(readFileSync(resolve(from, 'meta.json'), 'utf8'));
	if (meta.frameStart !== 0) throw new Error('the record holds calls before its frame');
	const counts = countCalls(ops);
	meta.counts = { all: counts, frame: counts };
	meta.diagnostic = true;
	meta.sha256 = { ...meta.sha256, trace: sha256(trace) };
	mkdirSync(out, { recursive: true });
	writeFileSync(resolve(out, 'trace.jsonl'), trace);
	writeFileSync(resolve(out, 'meta.json'), JSON.stringify(meta));
	copyFileSync(resolve(from, 'blobs.bin'), resolve(out, 'blobs.bin'));
	console.log(
		`${shaders} shader copies with ${reads} blended reads, trace SHA-256 ${meta.sha256.trace}`,
	);
}
