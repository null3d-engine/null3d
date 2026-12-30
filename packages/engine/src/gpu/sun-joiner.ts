// Puts the soft edges of the sun's shadow, and the shadows of the sky's clouds, into the shaders of a
// scene's materials, as text. The thread that draws loads this module, and the shader file that holds
// the functions, the first time a scene's sun has an angular size or its clouds cast shadows
// (`sun-join.ts`), so other pages download neither.
//
// The shader file is a build of the library's shadow functions in their SUN_JOIN form. A join gives
// a shader every item there whose name starts with `sun_soft_`, and the functions that `REPLACED` names
// in place of the shader's own. Those items call the shader's other shadow functions, so a join
// first checks that the shader has each of them with the same text. It finds every item by its name
// and refuses a shader that lacks one, so a shader never draws with a part of the join.

import type { GlslStage, ShaderVariants } from '../generated/shaders';

/** The function that the join replaces in every shader, where the shader reads the sun's shadow. */
const ENTRY = 'sun_shadow_unmixed';

/** The function that mixes that lookup by the light's strength, and with the clouds' shadows. */
const MIXED = 'sun_shadow';

/** The function that reads a point or spot light's shadow, and the one that lights a surface. */
const LOCAL = 'light_shadow';
const SURFACE = 'light_surface';
/** The value of the surface's function that holds the light which the contact shadows let through. */
const CONTACT = /\bcontact(?:_\d+)?\b/g;

/**
 * The shader's own functions that the join replaces. On WebGL2, the functions that read the sun's
 * shadow map read its texels themselves, because one texture unit cannot serve both ways to read.
 */
const REPLACED = { wgsl: [ENTRY, MIXED], glsl: ['sun_texels', 'sun_quick', ENTRY, MIXED] } as const;

/** The join's copy of the function that `ENTRY` names, which draws while the settings turn soft edges off. */
const FIXED = 'sun_soft_fixed';

/** The start of the name of each item that only a join has. */
const OWN = /^sun_soft_|^SunSoft[A-Z]|^SUN_SOFT_/;

/** The struct of the frame's shadow settings, which the join's build ends with values of its own. */
const SETTINGS = 'ShadowSettings';

/** The place of the sun's shadow map in the frame's group. */
const SHADOW_MAP = { group: 0, binding: 4 };

/** A function of a built shader. naga starts and ends each one at the start of a line. */
const FUNCTION = /^(?:fn |(?:highp )?\w+ )(\w+)\([^\n]*\{\n(?:[\s\S]*?\n)?\}$/gm;
/** A struct of a built shader. */
const STRUCT = /^struct (\w+) \{\n[\s\S]*?\n\};?$/gm;
/** A constant of a built shader, whose type follows its name in WGSL and stands before it in GLSL. */
const CONSTANT = /^const (?:(?:highp )?\w+(?:\[\d+\])* )?(\w+)(?::| =)[^\n]*;$/gm;
/** A texture, a sampler or a buffer of a built shader. GLSL names a texture by its place in a group. */
const RESOURCE =
	/^(?:@group\(\d+\) @binding\(\d+\)\s+var(?:<\w+(?:, \w+)?>)?|uniform highp \w+) (\w+)[:;][^\n]*$/gm;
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
	/** The structs and constants that only the join has. */
	private readonly head: string;
	/** The join's own struct of the shadow settings. */
	private readonly settings: string;
	/** Each constant of the shader that the join reads. */
	private readonly shared: Map<string, string>;
	/** Each texture, sampler and buffer that the join reads, which some shaders do not declare. */
	private readonly resources: Map<string, string>;

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		source: string,
		private readonly textures: GlslStage['textures'] = [],
	) {
		this.functions = itemsOf(source, FUNCTION);
		const own = [STRUCT, CONSTANT].flatMap((pattern) =>
			[...itemsOf(source, pattern)].filter(([name]) => OWN.test(name)),
		);
		this.settings = itemsOf(source, STRUCT).get(SETTINGS)?.text ?? '';
		this.head = own.map(([, item]) => `${item.text}\n\n`).join('');
		const read = new Set<string>();
		for (const [name, item] of this.functions)
			if (this.joins(name)) for (const word of item.text.match(NAMES) ?? []) read.add(word);
		const known = new Set([...this.functions.keys(), ...own.map(([name]) => name)]);
		for (const name of read)
			if (OWN.test(name) && !known.has(name))
				throw new Error(`the file of the soft shadow edges declares no ${name}`);
		const readOf = (pattern: RegExp) =>
			new Map(
				[...itemsOf(source, pattern)]
					.filter(([name]) => read.has(name) && !OWN.test(name))
					.map(([name, item]) => [name, item.text]),
			);
		this.shared = readOf(CONSTANT);
		this.resources = readOf(RESOURCE);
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
		const settings = itemsOf(source, STRUCT).get(SETTINGS);
		const members = settings?.text.replace(/\n\};?$/, '') ?? '';
		if (!settings || !this.settings.startsWith(members)) refuse(`its ${SETTINGS} are other ones`);
		const { text: old, at: start } = settings as Item;
		const constants = itemsOf(source, CONSTANT);
		for (const [name, text] of this.shared)
			if (constants.get(name)?.text !== text) refuse(`its constant ${name} is another one`);
		const fixed = plain(this.functions.get(FIXED)?.text ?? '').replaceAll(FIXED, ENTRY);
		// The debug view of the shadows declares no light tables, which hold the map of the clouds' shadows.
		const declared = itemsOf(source, RESOURCE);
		const brought = [...this.resources].filter(([name]) => !declared.has(name));
		const bring = brought.map(([, text]) => `${text}\n`).join('');
		// GLSL declares a struct before the struct that holds it, so the join's own come first.
		let joined = `${source.slice(0, start)}${bring}${this.head}${this.settings}`;
		let copied = start + old.length;
		// The items that wait for the next function that the join replaces. GLSL declares a function
		// before its callers, and the join's build keeps that order.
		let waiting = '';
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
			if (name === MIXED) break;
		}
		return joined + source.slice(copied);
	}

	/**
	 * `source`, a shader that `join` made, for a surface that takes the clouds' shadows and no other:
	 * it reads neither the objects' shadows nor the contact shadows.
	 */
	cloudsOnly(source: string): string {
		const host = itemsOf(source, FUNCTION);
		const answer = (text: string, value: string) =>
			`${text.slice(0, text.indexOf('{\n') + 2)}    return ${value};\n}`;
		const edit = (from: string, name: string, change: (text: string) => string): string => {
			const text = host.get(name)?.text;
			// A build that no lamp's shadow reaches holds no lookup for it.
			return text === undefined ? from : from.replace(text, () => change(text));
		};
		let made = edit(source, MIXED, (text) =>
			answer(text, `sun_soft_clouds(${/\((?:vec3 )?(\w+)/.exec(text)?.[1]})`),
		);
		made = edit(made, LOCAL, (text) => answer(text, '1.0'));
		return edit(made, SURFACE, (text) => {
			const body = text.indexOf('{\n');
			return text.slice(0, body) + text.slice(body).replace(CONTACT, '1.0');
		});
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
		const textures = stage.textures.map((texture) =>
			isMap(texture) ? { ...texture, sampler: null } : texture,
		);
		const brought = this.textures.filter(
			({ name }) => this.resources.has(name) && !textures.some((own) => own.name === name),
		);
		return {
			...stage,
			source: this.join(
				stage.source.replace(declared, `uniform highp sampler2DArray ${map.name};`),
			),
			textures: [...textures, ...brought],
		};
	}
}

/** The joiner of `target`, from the builds of its shader file. */
export function sunJoiner(target: 'wgsl' | 'glsl', builds: ShaderVariants): SunJoiner {
	for (const build of Object.values(builds)) {
		const stage = target === 'wgsl' ? build.wgsl : build.glsl?.main?.fragment;
		if (stage) return new SunJoiner(target, stage.source, (stage as Partial<GlslStage>).textures);
	}
	throw new Error(`the file of the soft shadow edges has no ${target} build`);
}
