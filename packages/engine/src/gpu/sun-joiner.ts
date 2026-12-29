// Puts the soft edges of the sun's and lamps' shadows, and the shadows of the sky's clouds, into the
// shaders of a scene's materials, as text. The thread that draws loads this module, and the shader
// file that holds the functions, the first time a scene's sun or a lamp has an angular size or its
// clouds cast shadows (`sun-join.ts`), so other pages download neither.
//
// The shader file is a build of the library's shadow functions in their SUN_JOIN form. A join gives
// a shader the items there that its own shadow lookups come to need: those whose name `OWN` matches, and
// the functions that `REPLACED` names in place of the shader's own. A shader that reads no lamp's
// shadow takes none of the lamps' items, and one that reads a lamp's alone takes none of the sun's.
// The items call the shader's other shadow functions, so a join first checks that the shader has each
// of them with the same text. It finds every item by its name and refuses a shader that lacks one, so
// a shader never draws with a part of the join. A joined function may also read a resource variable
// that the shader does not declare, such as the light tables of the clouds' shadows in a shader that
// reads none: the join adds its declaration, and a WebGL2 stage also adds the texture and sampler its
// bind group names.

import type {
	GlslStage,
	GlslTexture,
	GlslUniformBlock,
	ShaderVariants,
} from '../generated/shaders';

/** The function that the join replaces in every shader, where the shader reads the sun's shadow. */
const ENTRY = 'sun_shadow_unmixed';

/** The function that mixes that lookup by the light's strength, and with the clouds' shadows. */
const MIXED = 'sun_shadow';

/** The function that reads a point or spot light's shadow, and the one that lights a surface. */
const LOCAL = 'light_shadow';
const SURFACE = 'light_surface';
/**
 * The functions of a shader that takes tinted shadows: the sun's and a lamp's shadow with its color,
 * and the one that gives what the clouds and the far hills do to the light, which the join's own
 * function of that work answers for once the shader holds it.
 */
const TINTED = 'sun_shadow_factor';
const LOCAL_TINTED = 'light_shadow_factor';
const TINT_SKY = 'sun_tint_sky';
const SOFT_SKY = 'sun_soft_sky';
/** The value of the surface's function that holds the light which the contact shadows let through. */
const CONTACT = /\bcontact(?:_\d+)?\b/g;

/**
 * The shader's own functions that the join replaces. On WebGL2, the functions that read the sun's
 * shadow map read its texels themselves, because one texture unit cannot serve both ways to read.
 * `tile_block` does the same for the atlas of the hero's and the lamps' shadows.
 */
const REPLACED = {
	wgsl: ['tile_block', ENTRY, MIXED, LOCAL],
	glsl: ['sun_texels', 'sun_quick', 'tile_block', ENTRY, MIXED, LOCAL],
} as const;

/** The join's copy of the function that `ENTRY` names, which draws while the settings turn soft edges off. */
const FIXED = 'sun_soft_fixed';

/** The names of the items that only a join has: by how they start, and the two reads of the atlas. */
const OWN =
	/^(?:sun|lamp)_soft_|^land_shadow_|^(?:Sun|Lamp)Soft[A-Z]|^SunLand$|^(?:SUN|LAMP)_SOFT_|^tile_(?:stored|lit)$/;

/** The struct of the frame's shadow settings, which the join's build ends with values of its own. */
const SETTINGS = 'ShadowSettings';

/** The bindings of the sun's shadow map and of the atlas in the frame's group, which a join reads as floats. */
const SHADOW_GROUP = 0;
const SHADOW_BINDINGS: readonly number[] = [4, 9];

/** A function of a built shader. naga starts and ends each one at the start of a line. */
const FUNCTION = /^(?:fn |(?:highp )?\w+ )(\w+)\([^\n]*\{\n(?:[\s\S]*?\n)?\}$/gm;
/** A struct of a built shader. */
const STRUCT = /^struct (\w+) \{\n[\s\S]*?\n\};?$/gm;
/** A constant of a built shader, whose type follows its name in WGSL and stands before it in GLSL. */
const CONSTANT = /^const (?:(?:highp )?\w+(?:\[\d+\])* )?(\w+)(?::| =)[^\n]*;$/gm;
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
interface Resource {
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
function samePlace(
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
function sameSampler(
	a: GlslTexture['sampler'] | undefined,
	b: GlslTexture['sampler'] | undefined,
): boolean {
	if (a == null || b == null) return a == null && b == null;
	return a.group === b.group && a.binding === b.binding;
}

/** The resource variables that a built shader of `target` declares. */
function resourcesOf(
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

/** The function `text` with a body that returns `value` alone. */
function answer(text: string, value: string): string {
	return `${text.slice(0, text.indexOf('{\n') + 2)}    return ${value};\n}`;
}

/** The names of the parameters of the function `text`. */
function parametersOf(text: string): string[] {
	const list = text.slice(text.indexOf('(') + 1, text.indexOf(')'));
	return list.split(',').map((one) => /^\s*(?:(?:highp )?\w+ )?(\w+)/.exec(one)?.[1] ?? '');
}

/** The words of a text that may name an item. */
function wordsOf(text: string): Set<string> {
	return new Set(text.match(NAMES));
}

/** The shader text that joins make for one GPU path, from the build that holds the join's items. */
export class SunJoiner {
	private readonly functions: Map<string, Item>;
	/** The words of each function. */
	private readonly words: Map<string, ReadonlySet<string>>;
	/** The structs and constants that only the join has, by name. */
	private readonly own: Map<string, Item>;
	/** The join's own struct of the shadow settings. */
	private readonly settings: string;
	/** Each constant of the shader that the join reads. */
	private readonly shared: Map<string, string>;
	/** Each resource variable of the join's file. */
	private readonly resources: readonly Resource[];

	constructor(
		private readonly target: 'wgsl' | 'glsl',
		source: string,
		textures: readonly GlslTexture[] = [],
	) {
		this.functions = itemsOf(source, FUNCTION);
		this.words = new Map([...this.functions].map(([name, item]) => [name, wordsOf(item.text)]));
		this.own = new Map(
			[STRUCT, CONSTANT].flatMap((pattern) =>
				[...itemsOf(source, pattern)].filter(([name]) => OWN.test(name)),
			),
		);
		this.settings = itemsOf(source, STRUCT).get(SETTINGS)?.text ?? '';
		this.shared = new Map(
			[...itemsOf(source, CONSTANT)]
				.filter(([name]) => !OWN.test(name))
				.map(([name, item]) => [name, item.text]),
		);
		this.resources = resourcesOf(source, target, textures);
		for (const name of this.reach([MIXED, LOCAL]).words)
			if (OWN.test(name) && !this.functions.has(name) && !this.own.has(name))
				throw new Error(`the file of the soft shadow edges declares no ${name}`);
	}

	/**
	 * What the join gives a shader that holds the functions `held`, from its own shadow lookups on:
	 * the functions that they come to call, and the words of those functions and of the join's own
	 * structs and constants that they name.
	 */
	private reach(held: readonly string[]): { functions: Set<string>; words: Set<string> } {
		const functions = new Set([MIXED, ENTRY, LOCAL].filter((name) => held.includes(name)));
		// A shader with one half of the sun's lookup takes the sun's part, which then refuses it.
		if (functions.has(ENTRY)) functions.add(MIXED);
		const words = new Set<string>();
		for (const name of functions)
			for (const word of this.words.get(name) ?? []) {
				words.add(word);
				if (this.functions.has(word)) functions.add(word);
			}
		for (const word of wordsOf(this.settings)) words.add(word);
		for (const word of words)
			for (const more of wordsOf(this.own.get(word)?.text ?? '')) words.add(more);
		return { functions, words };
	}

	/** The resources that the join's functions read in a shader that holds the functions `held`. */
	private resourcesFor(held: readonly string[]): Resource[] {
		const { words } = this.reach(held);
		return this.resources.filter((resource) => words.has(resource.name));
	}

	/** `source`, a shader that receives shadows, with the soft edges. Throws when they do not fit it. */
	join(source: string): string {
		const host = itemsOf(source, FUNCTION);
		const reached = this.reach([...host.keys()]);
		const refuse = (why: string): never => {
			throw new Error(`the soft shadow edges do not fit a shader: ${why}`);
		};
		if (reached.functions.size === 0) refuse(`it has no function ${ENTRY}`);
		for (const [name] of host)
			if (OWN.test(name) && reached.functions.has(name)) refuse(`it already declares ${name}`);
		// The fog's light reads the height map itself, so it may hold a struct of the join already.
		const present = new Set<string>();
		for (const [name, { text }] of [...itemsOf(source, STRUCT), ...itemsOf(source, CONSTANT)]) {
			const own = this.own.get(name);
			if (!own || !reached.words.has(name)) continue;
			if (plain(text) !== plain(own.text)) refuse(`it already declares another ${name}`);
			present.add(name);
		}
		const settings = itemsOf(source, STRUCT).get(SETTINGS);
		const members = settings?.text.replace(/\n\};?$/, '') ?? '';
		if (!settings || !this.settings.startsWith(members)) refuse(`its ${SETTINGS} are other ones`);
		const { text: old, at: start } = settings as Item;
		const constants = itemsOf(source, CONSTANT);
		for (const [name, text] of this.shared)
			if (reached.words.has(name) && constants.get(name)?.text !== text)
				refuse(`its constant ${name} is another one`);
		const held = resourcesOf(source, this.target);
		const byName = new Map(held.map((resource) => [resource.name, resource]));
		const byPlace = new Map(
			held.map((resource) => [`${resource.group}:${resource.binding}`, resource]),
		);
		const missing: Resource[] = [];
		for (const resource of this.resources) {
			if (!reached.words.has(resource.name)) continue;
			const own = byName.get(resource.name);
			if (own !== undefined) {
				if (own.shape !== resource.shape) refuse(`its ${resource.name} is another one`);
				continue;
			}
			const place = byPlace.get(`${resource.group}:${resource.binding}`);
			if (place !== undefined)
				refuse(`it declares ${place.name} at group ${resource.group}, binding ${resource.binding}`);
			missing.push(resource);
		}
		const fixed = plain(this.functions.get(FIXED)?.text ?? '').replaceAll(FIXED, ENTRY);
		const added = [...new Set(missing.map((resource) => resource.declaration))];
		// GLSL declares a struct before the struct that holds it, so the join's own come first.
		const head = [...this.own]
			.filter(([name]) => reached.words.has(name) && !present.has(name))
			.map(([, item]) => `${item.text}\n\n`)
			.join('');
		const declarations = added.length > 0 ? `\n${added.join('\n')}` : '';
		let joined = `${source.slice(0, start)}${head}${this.settings}${declarations}`;
		let copied = start + old.length;
		// The items that wait for the next function that the join replaces. GLSL declares a function
		// before its callers, and the join's build keeps that order.
		let waiting = '';
		for (const [name, item] of this.functions) {
			if (!reached.functions.has(name)) continue;
			if (OWN.test(name)) {
				waiting += `${item.text}\n\n`;
				continue;
			}
			const own = host.get(name);
			if (!own) refuse(`it has no function ${name}`);
			const { text, at } = own as Item;
			if (this.replaces(name)) {
				if (name === ENTRY && plain(text) !== fixed) refuse(`its function ${name} is another one`);
				if (at < copied) refuse(`its function ${name} comes too early`);
				joined += source.slice(copied, at) + waiting + item.text;
				copied = at + text.length;
				waiting = '';
			} else if (plain(text) !== plain(item.text)) refuse(`its function ${name} is another one`);
		}
		let result = joined + source.slice(copied);
		const sky = host.get(TINT_SKY);
		if (sky && reached.functions.has(SOFT_SKY)) {
			// The join puts its own function before the one that it replaces for it, and GLSL needs a
			// function before its callers.
			const order = [...itemsOf(result, FUNCTION).keys()];
			if (order.indexOf(TINT_SKY) < order.indexOf(SOFT_SKY))
				refuse(`its function ${TINT_SKY} comes too early`);
			const call = `${SOFT_SKY}(${parametersOf(sky.text).join(', ')})`;
			result = result.replace(sky.text, () => answer(sky.text, call));
		}
		const problems = this.problems(result);
		if (problems.length > 0) refuse(problems.join('; '));
		return result;
	}

	/** True for a function of the shader that the join replaces. */
	private replaces(name: string): boolean {
		return (REPLACED[this.target] as readonly string[]).includes(name);
	}

	/**
	 * What `source`, a shader that `join` made, lacks from the resources that its joined functions
	 * read. With `textures` and `uniformBlocks`, a WebGL2 stage's lists are checked against them too.
	 */
	problems(
		source: string,
		textures?: readonly GlslTexture[],
		uniformBlocks?: readonly GlslUniformBlock[],
	): string[] {
		const held = new Map(
			resourcesOf(source, this.target).map((resource) => [resource.name, resource]),
		);
		const problems: string[] = [];
		for (const resource of this.resourcesFor([...itemsOf(source, FUNCTION).keys()])) {
			const own = held.get(resource.name);
			if (own === undefined) {
				problems.push(
					`it reads ${resource.name} at group ${resource.group}, binding ${resource.binding}, and does not declare it`,
				);
				continue;
			}
			if (own.shape !== resource.shape)
				problems.push(`its ${resource.name} is another one than ${resource.declaration}`);
			if (this.target === 'glsl' && resource.texture && textures !== undefined) {
				const entry = textures.find((texture) => texture.name === resource.name);
				if (entry === undefined) problems.push(`its stage names no texture for ${resource.name}`);
				else if (
					entry.group !== resource.group ||
					entry.binding !== resource.binding ||
					!sameSampler(entry.sampler, resource.sampler ?? null)
				)
					problems.push(`its stage names another texture or sampler for ${resource.name}`);
			}
			if (this.target === 'glsl' && own.block !== undefined && uniformBlocks !== undefined) {
				const entry = uniformBlocks.find((block) => block.name === own.block);
				if (entry === undefined) problems.push(`its stage binds no uniform block for ${own.block}`);
				else if (!samePlace(entry, own))
					problems.push(`its stage binds ${own.block} at another group or binding`);
			}
		}
		return problems;
	}

	/**
	 * `source`, a shader that `join` made, for a surface that takes the clouds' shadows and no other:
	 * it reads neither the objects' shadows nor the contact shadows.
	 */
	cloudsOnly(source: string): string {
		const host = itemsOf(source, FUNCTION);
		const color = (value: string) => `${this.target === 'wgsl' ? 'vec3<f32>' : 'vec3'}(${value})`;
		const edit = (from: string, name: string, change: (text: string) => string): string => {
			const text = host.get(name)?.text;
			// A build that no lamp's shadow reaches holds no lookup for it.
			return text === undefined ? from : from.replace(text, () => change(text));
		};
		let made = edit(source, MIXED, (text) =>
			answer(text, `sun_soft_clouds(${parametersOf(text)[0]})`),
		);
		made = edit(made, TINTED, (text) =>
			answer(text, color(`sun_soft_clouds(${parametersOf(text)[0]})`)),
		);
		made = edit(made, LOCAL, (text) => answer(text, '1.0'));
		made = edit(made, LOCAL_TINTED, (text) => answer(text, color('1.0')));
		return edit(made, SURFACE, (text) => {
			const body = text.indexOf('{\n');
			return text.slice(0, body) + text.slice(body).replace(CONTACT, '1.0');
		});
	}

	/**
	 * A fragment shader of WebGL2 with the soft edges, which fetch the texels of the shadow maps that
	 * the joined functions read. A map that only other functions of the shader read keeps its
	 * comparison sampler, such as the sun's map in the volumetric fog.
	 */
	joinStage(stage: GlslStage): GlslStage {
		const resources = this.resourcesFor([...itemsOf(stage.source, FUNCTION).keys()]);
		const fetched = (texture: { group: number; binding: number }) =>
			texture.group === SHADOW_GROUP &&
			SHADOW_BINDINGS.includes(texture.binding) &&
			resources.some((resource) => resource.texture && samePlace(resource, texture));
		let own = stage.source;
		for (const { name } of stage.textures.filter(fetched)) {
			const declared = `uniform highp sampler2DArrayShadow ${name};`;
			if (!own.includes(declared))
				throw new Error(`the soft shadow edges do not fit a shader: its ${name} is no shadow map`);
			own = own.replace(declared, `uniform highp sampler2DArray ${name};`);
		}
		const source = this.join(own);
		const textures = stage.textures.map((texture) =>
			fetched(texture) ? { ...texture, sampler: null } : texture,
		);
		const added: GlslTexture[] = [];
		for (const resource of resources) {
			if (!resource.texture) continue;
			const held = textures.find((texture) => texture.name === resource.name);
			if (held === undefined) {
				added.push({
					name: resource.name,
					group: resource.group,
					binding: resource.binding,
					sampler: resource.sampler ?? null,
				});
			} else if (
				held.group !== resource.group ||
				held.binding !== resource.binding ||
				!sameSampler(held.sampler, resource.sampler ?? null)
			) {
				throw new Error(
					`the soft shadow edges do not fit a shader: its ${resource.name} binds another texture or sampler`,
				);
			}
		}
		const heldBlocks = new Map(
			resourcesOf(stage.source, 'glsl')
				.filter((resource) => resource.block !== undefined)
				.map((resource) => [resource.name, resource.block as string]),
		);
		const uniformBlocks = [...stage.uniformBlocks];
		for (const resource of resources) {
			if (resource.block === undefined) continue;
			const block = heldBlocks.get(resource.name) ?? resource.block;
			const entry = uniformBlocks.find((held) => held.name === block);
			if (entry === undefined) {
				uniformBlocks.push({ name: block, group: resource.group, binding: resource.binding });
			} else if (!samePlace(entry, resource)) {
				throw new Error(
					`the soft shadow edges do not fit a shader: its ${block} sits at another group or binding`,
				);
			}
		}
		const joined: GlslStage = {
			...stage,
			source,
			textures: [...textures, ...added],
			uniformBlocks,
		};
		const problems = this.problems(joined.source, joined.textures, joined.uniformBlocks);
		if (problems.length > 0)
			throw new Error(`the soft shadow edges do not fit a shader: ${problems.join('; ')}`);
		return joined;
	}
}

/** The joiner of `target`, from the builds of its shader file. */
export function sunJoiner(target: 'wgsl' | 'glsl', builds: ShaderVariants): SunJoiner {
	for (const build of Object.values(builds)) {
		if (target === 'wgsl') {
			if (build.wgsl) return new SunJoiner('wgsl', build.wgsl.source);
		} else {
			const stage = build.glsl?.main?.fragment;
			if (stage) return new SunJoiner('glsl', stage.source, stage.textures);
		}
	}
	throw new Error(`the file of the soft shadow edges has no ${target} build`);
}
