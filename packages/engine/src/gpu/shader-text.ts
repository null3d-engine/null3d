// Reads the functions, structs, constants and resources of a built shader from its text, on either
// GPU path. The joiners that put code into the shaders of a scene's objects share it, and it loads
// with the first of them (`sun-joiner.ts`, `part-joiner.ts`).

import type { GlslTexture } from '../generated/shaders';

/** A function of a built shader. naga starts and ends each one at the start of a line. */
export const FUNCTION = /^(?:fn |(?:highp )?\w+ )(\w+)\([^\n]*\{\n(?:[\s\S]*?\n)?\}$/gm;
/** A struct of a built shader. */
export const STRUCT = /^struct (\w+) \{\n[\s\S]*?\n\};?$/gm;
/** A constant of a built shader, whose type follows its name in WGSL and stands before it in GLSL. */
export const CONSTANT = /^const (?:(?:highp )?\w+(?:\[\d+\])* )?(\w+)(?::| =)[^\n]*;$/gm;
/** The names in a text. */
const NAMES = /\b[A-Za-z_]\w*/g;

/** A resource variable of a built WGSL shader: its group and binding attributes and its declaration. */
const VARIABLE = /^((?:@(?:group|binding)\(\d+\)\s+)+)(var(?:<[^>]*>)?\s+\w+\s*:\s*[^;]+;)/gm;
/** A texture uniform of a built GLSL stage, whose name names its group and binding. */
const SAMPLER = /^uniform\s+[^;\n]*?\b(_group_(\d+)_binding_(\d+)_[a-z]+)\s*;\s*$/gm;
/** A uniform block of a built GLSL stage, whose member names the group and binding it sits at. */
const BLOCK = /^layout\(std140\)\s+uniform\s+(\w+)\s*\{\s*([^}]*)\}\s*;\s*$/gm;
/** A member of a uniform block: its type and the instance name that names its group and binding. */
const MEMBER =
	/(?:(?:lowp|mediump|highp)\s+)?([A-Za-z_]\w*)\s+(_group_(\d+)_binding_(\d+)_[a-z]+)\s*;/g;

/** A resource variable that a shader's joined functions may read. */
export interface Resource {
	readonly name: string;
	readonly group: number;
	readonly binding: number;
	/** The declaration that a shader with the resource holds, or that a join adds to one without it. */
	readonly declaration: string;
	/** The declaration's words with their spacing settled, for a comparison that ignores layout. */
	readonly shape: string;
	/** True for a GLSL texture uniform, which its stage's textures list also names. */
	readonly texture: boolean;
	/** For a GLSL uniform block member, the block's name, which its stage's uniformBlocks also names. */
	readonly block?: string;
	/** For a GLSL texture uniform, the sampler that the stage binds at its unit, or null for none. */
	readonly sampler?: GlslTexture['sampler'];
}

/** True when two placements of a block are the same group and binding. */
export function samePlace(
	a: { group: number; binding: number },
	b: { group: number; binding: number },
): boolean {
	return a.group === b.group && a.binding === b.binding;
}

/** The words of `text` in a line, for a comparison that ignores the layout of white space. */
function shape(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** True when two samplers are the same binding, both absent or both at one place. */
export function sameSampler(
	a: GlslTexture['sampler'] | undefined,
	b: GlslTexture['sampler'] | undefined,
): boolean {
	if (a == null || b == null) return a == null && b == null;
	return a.group === b.group && a.binding === b.binding;
}

/** The resource variables that a built shader of `target` declares. */
export function resourcesOf(
	source: string,
	target: 'wgsl' | 'glsl',
	textures: readonly GlslTexture[] = [],
): Resource[] {
	const resources: Resource[] = [];
	if (target === 'wgsl') {
		for (const match of source.matchAll(VARIABLE)) {
			const declaration = match[0];
			const group = Number(/@group\((\d+)\)/.exec(declaration)?.[1]);
			const binding = Number(/@binding\((\d+)\)/.exec(declaration)?.[1]);
			const name = /var(?:<[^>]*>)?\s+(\w+)\s*:/.exec(declaration)?.[1];
			if (name === undefined || !Number.isFinite(group) || !Number.isFinite(binding)) continue;
			resources.push({
				name,
				group,
				binding,
				declaration,
				shape: shape(declaration),
				texture: false,
			});
		}
		return resources;
	}
	for (const match of source.matchAll(SAMPLER)) {
		const declaration = match[0];
		const name = match[1] as string;
		resources.push({
			name,
			group: Number(match[2]),
			binding: Number(match[3]),
			declaration,
			shape: shape(declaration),
			texture: true,
			sampler: textures.find((texture) => texture.name === name)?.sampler ?? null,
		});
	}
	for (const match of source.matchAll(BLOCK)) {
		const declaration = match[0];
		const block = match[1] as string;
		for (const member of (match[2] as string).matchAll(MEMBER)) {
			const type = member[1] as string;
			const name = member[2] as string;
			resources.push({
				name,
				group: Number(member[3]),
				binding: Number(member[4]),
				declaration,
				shape: shape(`${type} ${name};`),
				texture: false,
				block,
			});
		}
	}
	return resources;
}

/** An item of a built shader: its text and where it starts. */
export interface Item {
	readonly text: string;
	readonly at: number;
}

/** The items of `source` that `pattern` finds, by name. */
export function itemsOf(source: string, pattern: RegExp): Map<string, Item> {
	const items = new Map<string, Item>();
	for (const match of source.matchAll(pattern))
		items.set(match[1] as string, { text: match[0], at: match.index });
	return items;
}

/**
 * A function's text without the numbers and underscores that the build adds to the end of a name
 * that something else in the shader has, which differ from shader to shader.
 */
export function plain(text: string): string {
	return text.replace(/\b_e\d+\b/g, '_e').replace(/_\d*\b/g, '');
}

/** The words of a text that may name an item. */
export function wordsOf(text: string): Set<string> {
	return new Set(text.match(NAMES));
}
