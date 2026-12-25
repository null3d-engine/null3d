// Rewrites the texture reads of a record's shaders so that the shader itself blends two mip levels.
// The result is a diagnostic record: it shows what a picture would be with another blend, and no run
// can pass by it.
//
//   node bench/native-h2/creek-frame/web/blended-reads.mjs --from <record> --out <folder>
//       [--way <name>] [--ramp <from>,<to>] [--cutout]
//
// --way names how a read is made. A GPU that shortens its own blend reads whole levels correctly, and
// it blends evenly inside the part of the way that --ramp names:
//   both    reads the two whole levels and mixes them; this is the default
//   skip    reads one whole level where the other has at most a sixteenth of the share
//   window  reads once, at a level that is moved into the GPU's own short ramp
//   window-skip  as window, but at a whole level where the other has at most a sixteenth of the share
//   mixed   as window, but as both where the sampler has anisotropy
//   short   mixes two whole levels over the ramp alone, which copies the fault onto another GPU
// --cutout rewrites only the shaders that discard pixels, such as those of leaves.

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
 * The part of the way between two levels over which the Galaxy S24 blends. The level probe shows a
 * slope of 12 around the middle.
 */
export const RAMP = [11 / 24, 13 / 24];

/** The lines that blend two levels, from `near`, `part` and a function that reads at a level. */
function blendLines(way, [start, end], read) {
	const mixed = (part) => `return mix(${read('near')}, ${read('near + 1.0')}, ${part});`;
	if (way === 'both') return mixed('part');
	if (way === 'short') return mixed(`saturate((part - ${start}) / ${end - start})`);
	if (way === 'window') return `return ${read(`near + ${start} + part * ${end - start}`)};`;
	if (way === 'window-skip')
		return `let inside = ${start} + part * ${end - start};
	let moved = select(select(inside, 0.0, part < 0.0625), 1.0, part > 0.9375);
	return ${read('near + moved')};`;
	if (way === 'skip')
		return `if (part < 0.0625) { return ${read('near')}; }
	if (part > 0.9375) { return ${read('near + 1.0')}; }
	${mixed('part')}`;
	throw new Error(`no way of blending is called ${way}`);
}

/**
 * The function that reads one texture with derivatives. It works out the level of detail as the
 * WebGPU specification describes. An anisotropic read scales the derivatives to the level that it
 * wants, which keeps their direction. An isotropic read names the level.
 */
const derivativeRead = (name, map, sampler, lines, anisotropy) => `
fn ${name}(uv: vec2<f32>, layer: i32, dx: vec2<f32>, dy: vec2<f32>) -> vec4<f32> {
	let size = vec2<f32>(textureDimensions(${map}));
	let across = length(dx * size);
	let down = length(dy * size);
	let longest = max(across, down);
	let texels = max(max(min(across, down), longest / ${anisotropy.toFixed(1)}), 1e-6);
	let last = f32(textureNumLevels(${map}) - 1u);
	let held = clamp(log2(texels), 0.0, last);
	let near = min(floor(held), max(last - 1.0, 0.0));
	let part = held - near;
	${lines((level) =>
		anisotropy === 1
			? `textureSampleLevel(${map}, ${sampler}, uv, layer, ${level})`
			: `textureSampleGrad(${map}, ${sampler}, uv, layer, dx * (exp2(${level}) / texels), dy * (exp2(${level}) / texels))`,
	)}
}
`;

/** The function that reads one cube map at a level that the shader names. */
const levelRead = (name, map, sampler, lines) => `
fn ${name}(at: vec3<f32>, level: f32) -> vec4<f32> {
	let last = f32(textureNumLevels(${map}) - 1u);
	let held = clamp(level, 0.0, last);
	let near = min(floor(held), max(last - 1.0, 0.0));
	let part = held - near;
	${lines((each) => `textureSampleLevel(${map}, ${sampler}, at, ${each})`)}
}
`;

/**
 * A shader whose reads of mipmapped 2D arrays and cubes blend in the shader. `anisotropyOf` gives
 * the anisotropy of the sampler that a shader variable is bound to.
 */
export function blendedReads(code, anisotropyOf, { way, ramp, cutout }) {
	if (cutout && !/\bdiscard\b/.test(code)) return { code, reads: 0 };
	const types = new Map(
		[...code.matchAll(/var (\w+): (texture_\w+)<f32>/g)].map(([, name, type]) => [name, type]),
	);
	const linesOf = (anisotropy) => {
		const one = way === 'mixed' ? (anisotropy === 1 ? 'window' : 'both') : way;
		return (read) => blendLines(one, ramp, read);
	};
	const added = new Map();
	const add = (make, map, sampler, anisotropy) => {
		const name = `blended_${map}_${sampler}`;
		added.set(name, make(name, map, sampler, linesOf(anisotropy), anisotropy));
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
			call = `${add(levelRead, map, sampler, 1)}(${at}, ${rest[0]})`;
		if (!call) continue;
		out += code.slice(from, found.index) + call;
		from = end;
	}
	return { code: out + code.slice(from) + [...added.values()].join(''), reads: added.size };
}

/** The functions that a page needs to rewrite its own shaders, by name. */
export const REWRITE = { callArguments, blendLines, derivativeRead, levelRead, blendedReads };

/**
 * The operations of a record whose reads blend in the shader. A shader can serve draws whose
 * samplers differ in anisotropy. It then gets one copy for each set of values, with its own
 * pipeline, which the draws of that set use.
 */
function blendRecord(ops, form) {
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
			const changed = blendedReads(descriptor.code, (variable) => values[variable] ?? 1, form);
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
	const form = {
		way: option('--way', 'both'),
		ramp: option('--ramp')?.split(',').map(Number) ?? RAMP,
		cutout: process.argv.includes('--cutout'),
	};
	const { ops, shaders, reads } = blendRecord(
		lines.map((line) => JSON.parse(line)),
		form,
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
