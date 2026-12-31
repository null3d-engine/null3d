// Puts the parts that few scenes draw into the shaders of a scene's objects, as text: colored
// shadows, wetness, surface masks, hexagon tiling, the light probe grid, the fog that takes the
// sky's color and the cheap light under the surface. A built shader holds each part's functions in
// a short form that gives what a scene without the part shows, so such a scene downloads no code of
// the part and runs no test for it. The thread that draws loads this module, and the shader file
// that holds the parts, the first time a scene asks for one (`late-code.ts`).
//
// A join puts the part's function in the place of the shader's own function of the same name, and
// adds what it calls and the shader lacks: functions, structs, constants and variables. A called
// function that the shader has stays the shader's own. Where a part's function builds on the one
// that it replaces, it calls that one by its name with `_once` after it, and the join keeps the
// shader's own function under that name. A resource that the shader holds at the binding the part
// names, with the same type under another name (as a build renames a clashing item), is that
// resource: the part then reads the shader's name for it. The join refuses a shader that does not
// fit, so a shader never draws with half of a part.

import type { GlslStage, GlslTexture, ShaderVariants } from '../generated/shaders';
import {
	CONSTANT,
	FUNCTION,
	type Item,
	itemsOf,
	plain,
	type Resource,
	resourcesOf,
	STRUCT,
	sameSampler,
	wordsOf,
} from './shader-text';

/** The functions that each part puts in place of a shader's own. */
export const PART_FUNCTIONS = {
	shadow_tint: ['sun_shadow_factor', 'light_shadow_factor'],
	wetness: ['wet_look'],
	surface_masks: ['masked_look'],
	hex_tiling: [
		'base_color_texel',
		'metal_rough_texel',
		'normal_texel',
		'occlusion_texel',
		'emissive_texel',
		'light_texel',
		'specular_intensity_texel',
		'specular_color_texel',
		'coat_normal_texel',
		'direction_texel',
	],
	sky_fog: ['fog_light'],
	probe_grid: ['probe_grid_light', 'probe_grid_behind'],
	scatter: ['note_scatter', 'light_under_surface'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** A part of the shaders that the engine joins on first use. */
export type JoinedPart = keyof typeof PART_FUNCTIONS;

/** The ending of the name that the shader's own function keeps, where a part's function calls it. */
const ONCE = '_once';

/**
 * The variables of the part's file that hold what the shader read for its pixel. A shader without
 * one of them would give the part zeros.
 */
const FROM_SHADER: readonly string[] = ['material_row', 'map_material'];

/** A variable of a built shader that is no resource: a value that a fragment keeps for itself. */
const VARIABLE = /^(?:var<private> (\w+):|(?:highp )?\w+ (\w+) = )[^\n]*;$/gm;

/** A function's text up to its body. */
const headOf = (text: string): string => text.slice(0, text.indexOf('{\n'));

/** The types that the function `text` takes and gives. The build may number its parameters' names. */
function typesOf(text: string): string {
	const head = headOf(text);
	const open = head.indexOf('(');
	const close = head.lastIndexOf(')');
	const takes = head
		.slice(open + 1, close)
		.split(/,\s*(?=\w+(?::| ))/)
		.map((one) => (one.includes(':') ? one.replace(/^\s*\w+/, '') : one.replace(/\w+\s*$/, '')));
	const gives = head.startsWith('fn ') ? head.slice(close + 1) : head.slice(0, head.indexOf(' '));
	return [...takes, gives].map((type) => type.replace(/\s+/g, '')).join(',');
}

/** The variables of a shader that are no resources, by name. */
function variablesOf(source: string): Map<string, string> {
	return new Map(
		[...source.matchAll(VARIABLE)].map((match) => [(match[1] ?? match[2]) as string, match[0]]),
	);
}

/** Every word of a text. */
const WORDS = /\b[A-Za-z_]\w*\b/g;

/**
 * `resource`'s declaration with its name left out, so that two resources at one binding that name
 * the same type compare equal when a shader's build gave one of them another name.
 */
function typeShape(resource: Resource): string {
	return resource.shape.replace(new RegExp(`\\b${resource.name}\\b`), '*');
}

/** The parts' functions for one GPU path, from the one build of their shader file. */
export class PartJoiner {
	private readonly functions: ReadonlyMap<string, string>;
	private readonly kinds: ReadonlyMap<string, string>;
	private readonly constants: ReadonlyMap<string, string>;
	private readonly variables: ReadonlyMap<string, string>;
	private readonly resources: readonly Resource[];

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		source: string,
		textures: readonly GlslTexture[] = [],
	) {
		const texts = (pattern: RegExp) =>
			new Map([...itemsOf(source, pattern)].map(([name, { text }]) => [name, text]));
		this.functions = texts(FUNCTION);
		this.kinds = texts(STRUCT);
		this.constants = texts(CONSTANT);
		this.variables = variablesOf(source);
		this.resources = resourcesOf(source, target, textures);
		for (const place of Object.values(PART_FUNCTIONS).flat())
			if (!this.functions.has(place))
				throw new Error(`the shader file of the parts has no ${place}`);
	}

	/** True when the shader `source` has a function that the part `name` replaces. */
	fits(name: JoinedPart, source: string): boolean {
		return PART_FUNCTIONS[name].some((place) => source.includes(` ${place}(`));
	}

	/**
	 * `source` with the part `name`, the resources that the part reads and those of them that the
	 * shader lacked. Throws when the part does not fit it.
	 */
	join(
		name: JoinedPart,
		source: string,
	): { source: string; reads: readonly Resource[]; added: readonly Resource[] } {
		const refuse = (why: string): never => {
			throw new Error(`the part ${name} does not fit a shader: ${why}`);
		};
		const host = itemsOf(source, FUNCTION);
		const own = (one: string) => (host.get(one) as Item).text;
		const places: readonly string[] = PART_FUNCTIONS[name];
		const replaced = places.filter((place) => host.has(place));
		const { words, added, kept } = this.reach(replaced, host, refuse);
		const missing = (
			mine: ReadonlyMap<string, string>,
			held: ReadonlyMap<string, string>,
			what: string,
		) => {
			const texts: string[] = [];
			for (const [one, text] of mine) {
				if (!words.has(one)) continue;
				const other = held.get(one);
				if (other === undefined) texts.push(text);
				else if (plain(other) !== plain(text)) refuse(`its ${what} ${one} is another one`);
			}
			return texts;
		};
		const textsOf = (pattern: RegExp) =>
			new Map([...itemsOf(source, pattern)].map(([one, { text }]) => [one, text]));
		const kinds = missing(this.kinds, textsOf(STRUCT), 'struct');
		const constants = missing(this.constants, textsOf(CONSTANT), 'constant');
		const variables = missing(this.variables, variablesOf(source), 'variable');
		const held = variablesOf(source);
		for (const one of FROM_SHADER)
			if (words.has(one) && !held.has(one)) refuse(`it has no variable ${one}`);
		const reads = this.resources.filter((resource) => words.has(resource.name));
		const renamed = new Map<string, string>();
		const more = this.lacks(reads, source, refuse, renamed);
		// The part's own functions read a resource of the shader that its build renamed by the
		// shader's name for it.
		const rename = (text: string): string =>
			renamed.size === 0 ? text : text.replace(WORDS, (word) => renamed.get(word) ?? word);
		const declared = new Set(more.map((resource) => resource.declaration));
		// The shader's own functions that the part builds on go to the end, under their other names.
		const once = kept.map((one) => own(one).replace(` ${one}(`, ` ${one}${ONCE}(`));
		// GLSL declares a function before its callers. The shader may hold one that the part calls
		// after the place where the part calls it, so each gets a declaration without a body first.
		const bodies = [...this.functions]
			.filter(([one]) => added.has(one))
			.map(([, text]) => rename(text));
		const called = [...words].filter((word) => host.has(word) && !replaced.includes(word)).map(own);
		const heads =
			this.target === 'glsl'
				? [...called, ...once, ...bodies].map((text) => `${headOf(text).trimEnd()};`).join('\n')
				: '';
		const head = [...kinds, ...constants, ...variables, ...declared, heads, ...bodies]
			.filter((text) => text !== '')
			.map((text) => `${text}\n\n`)
			.join('');
		let joined = '';
		let copied = 0;
		for (const place of [...host.keys()].filter((one) => replaced.includes(one))) {
			const { text, at } = host.get(place) as Item;
			const body = rename(this.functions.get(place) as string);
			joined += `${source.slice(copied, at)}${copied === 0 ? head : ''}${body}`;
			copied = at + text.length;
		}
		joined += source.slice(copied);
		for (const text of once) joined += `\n${text}\n`;
		return { source: joined, reads, added: more };
	}

	/**
	 * What the part's functions `replaced` come to call in a shader with the functions `host`: every
	 * word of the calls, the functions that the shader lacks, and those of its own that it must keep
	 * under another name.
	 */
	private reach(
		replaced: readonly string[],
		host: ReadonlyMap<string, Item>,
		refuse: (why: string) => never,
	): { words: Set<string>; added: Set<string>; kept: string[] } {
		const words = new Set<string>();
		const added = new Set<string>();
		const kept: string[] = [];
		const fit = (name: string, text: string): string => {
			const own = host.get(name);
			if (!own) return refuse(`it has no function ${name}`);
			if (typesOf(own.text) !== typesOf(text)) refuse(`its ${name} takes other values`);
			return own.text;
		};
		const read = (text: string) => {
			for (const word of wordsOf(text)) {
				if (words.has(word)) continue;
				words.add(word);
				const called = this.functions.get(word);
				if (called === undefined || replaced.includes(word)) {
					read(this.kinds.get(word) ?? this.constants.get(word) ?? this.variables.get(word) ?? '');
				} else if (word.endsWith(ONCE)) {
					const name = word.slice(0, -ONCE.length);
					read(fit(name, called));
					kept.push(name);
				} else if (host.has(word)) fit(word, called);
				else {
					added.add(word);
					read(called);
				}
			}
		};
		for (const place of replaced) {
			const text = this.functions.get(place) as string;
			fit(place, text);
			read(text);
		}
		return { words, added, kept };
	}

	/**
	 * The resources of `reads` that the shader `source` lacks. A shader resource at the binding a
	 * part resource names, with the same type, is that resource under the shader's name for it:
	 * `renamed` takes the part's name and gives the shader's. A different type at the binding is
	 * another resource, which the join refuses.
	 */
	private lacks(
		reads: readonly Resource[],
		source: string,
		refuse: (why: string) => never,
		renamed: Map<string, string>,
	): Resource[] {
		const held = resourcesOf(source, this.target);
		return reads.filter((resource) => {
			const { name, group, binding } = resource;
			const own = held.find((one) => one.name === name);
			if (own) {
				if (own.shape !== resource.shape) refuse(`its ${name} is another one`);
				return false;
			}
			const there = held.find((one) => one.group === group && one.binding === binding);
			if (there === undefined) return true;
			// A build renames an item whose name another module takes, as a custom material's
			// build renames the mesh module's frame beside the built-in one.
			if (typeShape(there) !== typeShape(resource)) refuse(`its ${there.name} is another one`);
			renamed.set(name, there.name);
			return false;
		});
	}

	/** `stage`, a fragment shader of WebGL2, with the part `name` and the textures that it reads. */
	joinStage(name: JoinedPart, stage: GlslStage): GlslStage {
		const { source, reads, added } = this.join(name, stage.source);
		const textures = [...stage.textures];
		const uniformBlocks = [...stage.uniformBlocks];
		for (const { name: held, group, binding, texture, sampler = null, block } of added)
			if (texture) textures.push({ name: held, group, binding, sampler });
			else if (block !== undefined && !uniformBlocks.some((one) => one.name === block))
				uniformBlocks.push({ name: block, group, binding });
		// A read of one texel ignores the texture's sampler, so it fits a shader that samples the
		// texture as well, whichever of the two brought it.
		for (const { name: held, texture, sampler } of reads) {
			if (!texture || !sampler) continue;
			const at = textures.findIndex((one) => one.name === held);
			const own = textures[at] as (typeof textures)[number];
			if (own.sampler && !sameSampler(own.sampler, sampler))
				throw new Error(
					`the part ${name} does not fit a shader: its ${held} takes another sampler`,
				);
			textures[at] = { ...own, sampler };
		}
		return { ...stage, source, textures, uniformBlocks };
	}
}

/** The joiner of the parts for one GPU path, from the builds of their shader file. */
export function partJoiner(target: 'wgsl' | 'glsl', builds: ShaderVariants): PartJoiner {
	for (const build of Object.values(builds)) {
		if (target === 'wgsl' && build.wgsl) return new PartJoiner('wgsl', build.wgsl.source);
		const stage = build.glsl?.main?.fragment;
		if (target === 'glsl' && stage) return new PartJoiner('glsl', stage.source, stage.textures);
	}
	throw new Error('the shader file of the parts has no build for this GPU path');
}
