// Puts the soft edges of the sun's shadow into the shaders of a scene's materials, as text. The
// thread that draws loads this module, and the shader file that holds the functions, the first time
// a scene's sun has an angular size (`sun-join.ts`), so other pages download neither.
//
// The shader file is a build of the library's shadow functions in their SUN_JOIN form. A join gives
// a shader every item there whose name starts with `sun_soft_`, and the functions that `REPLACED` names
// in place of the shader's own. Those items call the shader's other shadow functions, so a join
// first checks that the shader has each of them with the same text. It finds every item by its name
// and refuses a shader that lacks one, so a shader never draws with a part of the join.

import type { GlslStage, ShaderVariants } from '../generated/shaders';

/** The function that the join replaces in every shader, where the shader reads the sun's shadow. */
const ENTRY = 'sun_shadow_unmixed';

/**
 * The shader's own functions that the join replaces. On WebGL2, the function that compares four
 * texels then reads their depths itself, because one texture unit cannot serve both ways to read.
 */
const REPLACED = { wgsl: [ENTRY], glsl: ['sun_texels', ENTRY] } as const;

/** The join's copy of the function that `ENTRY` names, which draws while the settings turn soft edges off. */
const FIXED = 'sun_soft_fixed';

/** The start of the name of each item that only a join has. */
const OWN = /^sun_soft_|^SunSoft[A-Z]|^SUN_SOFT_/;

/** The place of the sun's shadow map in the frame's group. */
const SHADOW_MAP = { group: 0, binding: 4 };

/** A function of a built shader. naga starts and ends each one at the start of a line. */
const FUNCTION = /^(?:fn |(?:highp )?\w+ )(\w+)\([^\n]*\{\n(?:[\s\S]*?\n)?\}$/gm;
/** A struct of a built shader. */
const STRUCT = /^struct (\w+) \{\n[\s\S]*?\n\};?$/gm;
/** A constant of a built shader, whose type follows its name in WGSL and stands before it in GLSL. */
const CONSTANT = /^const (?:(?:highp )?\w+(?:\[\d+\])* )?(\w+)(?::| =)[^\n]*;$/gm;
/** The names in a text. */
const NAMES = /\b[A-Za-z_]\w*/g;

/** An item of a built shader: its text and where it starts. */
interface Item {
	readonly text: string;
	readonly at: number;
}

/** The items of `source` that `pattern` finds, by name. */
function itemsOf(source: string, pattern: RegExp): Map<string, Item> {
	const items = new Map<string, Item>();
	for (const match of source.matchAll(pattern))
		items.set(match[1] as string, { text: match[0], at: match.index });
	return items;
}

/**
 * A function's text without the numbers and underscores that the build adds to the end of a name
 * that something else in the shader has, which differ from shader to shader.
 */
function plain(text: string): string {
	return text.replace(/\b_e\d+\b/g, '_e').replace(/_\d*\b/g, '');
}

/** The shader text that joins make for one GPU path, from the build that holds the join's items. */
export class SunJoiner {
	private readonly functions: Map<string, Item>;
	/** The structs and constants that only the join has, then each constant that the join reads. */
	private readonly head: string;
	private readonly shared: Map<string, string>;

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		source: string,
	) {
		this.functions = itemsOf(source, FUNCTION);
		const own = [STRUCT, CONSTANT].flatMap((pattern) =>
			[...itemsOf(source, pattern)].filter(([name]) => OWN.test(name)),
		);
		this.head = own.map(([, item]) => `${item.text}\n\n`).join('');
		const read = new Set<string>();
		for (const [name, item] of this.functions)
			if (this.joins(name)) for (const word of item.text.match(NAMES) ?? []) read.add(word);
		const known = new Set([...this.functions.keys(), ...own.map(([name]) => name)]);
		for (const name of read)
			if (OWN.test(name) && !known.has(name))
				throw new Error(`the file of the soft shadow edges declares no ${name}`);
		this.shared = new Map(
			[...itemsOf(source, CONSTANT)]
				.filter(([name]) => read.has(name) && !OWN.test(name))
				.map(([name, item]) => [name, item.text]),
		);
	}

	/** True for a function that the join gives a shader. */
	private joins(name: string): boolean {
		return OWN.test(name) || (REPLACED[this.target] as readonly string[]).includes(name);
	}

	/** `source`, a shader that receives shadows, with the soft edges. Throws when they do not fit it. */
	join(source: string): string {
		const host = itemsOf(source, FUNCTION);
		const refuse = (why: string): never => {
			throw new Error(`the soft shadow edges do not fit a shader: ${why}`);
		};
		for (const [name] of [...host, ...itemsOf(source, STRUCT), ...itemsOf(source, CONSTANT)])
			if (OWN.test(name) && this.owns(name)) refuse(`it already declares ${name}`);
		const constants = itemsOf(source, CONSTANT);
		for (const [name, text] of this.shared)
			if (constants.get(name)?.text !== text) refuse(`its constant ${name} is another one`);
		const fixed = plain(this.functions.get(FIXED)?.text ?? '').replaceAll(FIXED, ENTRY);
		let joined = '';
		let copied = 0;
		// The items that wait for the next function that the join replaces. GLSL declares a function
		// before its callers, and the join's build keeps that order.
		let waiting = this.head;
		for (const [name, item] of this.functions) {
			if (OWN.test(name)) {
				waiting += `${item.text}\n\n`;
				continue;
			}
			const own = host.get(name);
			if (!own) refuse(`it has no function ${name}`);
			const { text, at } = own as Item;
			if (this.joins(name)) {
				if (name === ENTRY && plain(text) !== fixed) refuse(`its function ${name} is another one`);
				if (at < copied) refuse(`its function ${name} comes too early`);
				joined += source.slice(copied, at) + waiting + item.text;
				copied = at + text.length;
				waiting = '';
			} else if (plain(text) !== plain(item.text)) refuse(`its function ${name} is another one`);
			if (name === ENTRY) break;
		}
		return joined + source.slice(copied);
	}

	private owns(name: string): boolean {
		return this.functions.has(name) || this.head.includes(` ${name}`);
	}

	/** A fragment shader of WebGL2 with the soft edges, which fetch the shadow map's texels. */
	joinStage(stage: GlslStage): GlslStage {
		const isMap = (texture: { group: number; binding: number }) =>
			texture.group === SHADOW_MAP.group && texture.binding === SHADOW_MAP.binding;
		const map = stage.textures.find(isMap);
		const declared = `uniform highp sampler2DArrayShadow ${map?.name};`;
		if (!map || !stage.source.includes(declared))
			throw new Error('the soft shadow edges do not fit a shader: it has no shadow map');
		return {
			...stage,
			source: this.join(
				stage.source.replace(declared, `uniform highp sampler2DArray ${map.name};`),
			),
			textures: stage.textures.map((texture) =>
				isMap(texture) ? { ...texture, sampler: null } : texture,
			),
		};
	}
}

/** The joiner of `target`, from the builds of its shader file. */
export function sunJoiner(target: 'wgsl' | 'glsl', builds: ShaderVariants): SunJoiner {
	for (const build of Object.values(builds)) {
		const source = target === 'wgsl' ? build.wgsl?.source : build.glsl?.main?.fragment.source;
		if (source) return new SunJoiner(target, source);
	}
	throw new Error(`the file of the soft shadow edges has no ${target} build`);
}
