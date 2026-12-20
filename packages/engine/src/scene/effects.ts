// Custom effects: full-screen passes of the sketch's own WGSL, which `post.addEffect` adds. Each
// effect's WGSL declares `fn effect(input: EffectInput) -> vec4f`, which the null3D Vite plugin
// builds into the engine's effect template. The engine runs the effects on the scene's HDR color,
// after the exposure and before bloom and the tone curve, in the order of their `order` values.
//
// The chain keeps the effects in run order and gives the core the effects from the first place
// that changed. A uniform's new value goes to the core with its effect's other uniforms, through
// the core's block of effect values, so setting a uniform every frame allocates nothing.
//
// An effect's WGSL can declare textures of its own, as a custom material's can, which the
// `textures` option gives: textures from files or data, or the textures of render passes. Such an
// effect draws in a pass of its own.
//
// The chain also joins effects (D-71). An effect that reads its input image at its own pixel alone
// joins the group of the effect before it, so the group draws in one pass, and the last group
// folds into the final pass. The chain gives each group and the fold a template of its own, whose
// shader the thread that draws joins from the effects' pieces, and tells the core. A group's size
// has a cap, the WGSL that its pieces add to their host, so no joined shader grows past the size
// that drivers are known to build; a larger group splits.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	EFFECT_BLOOM_SHIFT,
	EFFECT_DEPTH,
	EFFECT_FLOATS,
	EFFECT_MAX,
	EFFECT_TEXTURES,
} from '../generated/core';
import type { ShaderVariants } from '../generated/shaders';
import type { EffectPieces, PieceBuilds } from '../gpu/effect-join';
import { hexValue, invalidColor } from '../math/hex';
import { BRIGHTEST, type ColorInput, writeLinearColor } from './color';
import type { CoreMemory } from './memory';
import { type CompiledWgsl, textureSlots } from './resources';
import type { BuildsLoader, ShaderTemplates } from './shader-templates';
import type { Texture } from './textures';
import type { TextureValues, UniformType, UniformValue, UniformValues } from './wgsl-uniforms';

/**
 * Options of `post.addEffect`: the effect's WGSL, the first values of its uniforms, and its place
 * among the effects. `Wgsl` is the type of the effect's WGSL. It gives the names and types of the
 * uniforms.
 *
 * @category api/post
 */
export interface EffectOptions<Wgsl extends string | CompiledWgsl = string | CompiledWgsl> {
	/**
	 * The effect's WGSL, compiled by the null3D Vite plugin. It declares
	 * `fn effect(input: EffectInput) -> vec4f`, which the engine calls for each pixel of the
	 * scene's image. It can declare `struct Uniforms`, whose fields the effect reads from
	 * `uniforms`. Effects made from the same WGSL share their shader.
	 */
	wgsl: Wgsl;
	/**
	 * The first value of each uniform, by name. A uniform without one starts at 0. When TypeScript
	 * can see the WGSL's uniforms, a name that the WGSL does not declare fails the type check.
	 */
	uniforms?: NoInfer<
		[keyof UniformValues<Wgsl>] extends [never]
			? { readonly [name: string]: never }
			: UniformValues<Wgsl>
	>;
	/**
	 * The texture of each `var name: texture_2d<f32>;` that the WGSL declares, by name: a texture
	 * from files or data, or a render pass's texture from `textures.fromPass`. The WGSL samples it
	 * as `textureSampleLevel(name, nameSampler, uv, 0.0)`. A texture samples as white until its
	 * image is on the GPU, and a declared texture without one stays white. An effect with textures
	 * draws in a pass of its own. The textures are fixed when the effect is added.
	 */
	textures?: NoInfer<TextureValues<Wgsl>>;
	/**
	 * The effect's place among the effects: effects run from the lowest order to the highest, and
	 * effects of the same order run in the order they were added. It is 0 by default.
	 */
	order?: number;
	/**
	 * The level of bloom's chain that the effect reads, from 0 for the narrowest glow to 9 for the
	 * widest, for WGSL that calls `effectBloom`. The effect reads the level at any pixel of the
	 * image, so it draws in a pass of its own. Turn bloom on, with `post.set({ bloom })`, to give the
	 * chain to the effect. A level that the chain does not draw reads black.
	 */
	bloomLevel?: number;
}

/**
 * A custom effect that `post.addEffect` added. `post.setEffectUniform` changes its uniforms, and
 * `post.removeEffect` removes it. `Values` gives the names and types of its uniforms.
 *
 * @category api/post
 */
export class Effect<Values = UniformValues<string>> {
	/** @internal The values of its uniforms, as the shader build placed them. */
	readonly values = new Float32Array(EFFECT_FLOATS);
	/** @internal The handle of each texture that its WGSL declares, or 0. */
	readonly textures = new Uint32Array(EFFECT_TEXTURES);
	/** @internal Its place in the run order, or -1 once it was removed. */
	place = -1;
	declare private readonly uniformValues: Values;

	/** @internal */
	constructor(
		/** @internal The render pipeline template of its compiled WGSL. */
		readonly template: number,
		/** @internal True when it reads the scene's depth. */
		readonly depth: boolean,
		/** @internal True when it joins the effect before it: it reads its own pixel alone. */
		readonly joins: boolean,
		/** @internal The level of bloom's chain that it reads, or -1 for none. */
		readonly bloomLevel: number,
		/** @internal True when it draws in a pass of its own: it declares textures or reads bloom. */
		readonly alone: boolean,
		/** @internal The WGSL that its pieces add to a group's host and to the final pass's. */
		readonly pieceSizes: PieceSizes,
		/** @internal Its uniforms by name. */
		readonly uniforms: ReadonlyMap<string, EffectUniform>,
		/** @internal Its order value. */
		readonly order: number,
		/** @internal How many effects were added before it, which breaks ties of order. */
		readonly sequence: number,
	) {}

	/** True until `post.removeEffect` removes the effect. */
	get live(): boolean {
		return this.place >= 0;
	}
}

/** A uniform of a custom effect: its type, and the float of the effect's values it starts at. */
interface EffectUniform {
	readonly name: string;
	readonly type: UniformType;
	readonly offset: number;
}

/** A custom effect's WGSL as the plugin compiles it. */
export interface CompiledEffect extends CompiledWgsl {
	readonly kind: 'effect';
	readonly uniforms: readonly EffectUniform[];
	readonly depth: boolean;
	readonly bloom: boolean;
	readonly joins: boolean;
	readonly textures: readonly { readonly name: string; readonly offset: number }[];
	/**
	 * The effect template's variants with the WGSL. A module's value leaves them out: they load on
	 * first use, through `builds`.
	 */
	readonly variants: ShaderVariants;
	/** Imports the effect's builds for one GPU path, which load on first use. */
	readonly builds?: BuildsLoader;
	readonly pieces: EffectPieces;
}

/** A custom tone curve's WGSL as the plugin compiles it. */
interface CompiledToneCurve extends CompiledWgsl {
	readonly kind: 'toneCurve';
	/**
	 * The final pass's variants with the curve. A module's value leaves them out: they load on
	 * first use, through `builds`.
	 */
	readonly variants: ShaderVariants;
	/** Imports the curve's builds for one GPU path, which load on first use. */
	readonly builds?: BuildsLoader;
	readonly pieces: EffectPieces;
}

/** The characters of WGSL that a shader's pieces add to each host, at most over its builds. */
interface PieceSizes {
	readonly group: number;
	readonly fold: number;
}

/**
 * The most WGSL that the pieces of one group may add to its host, in characters, and the most that
 * the pieces of a fold, effects and tone curve, may add to the final pass. A joined shader then
 * stays within about 25 KB: the group's host takes about 1.7 KB and the final pass about 16.8 KB.
 * Each effect's size counts the helpers it shares with the others, which a joined shader holds
 * once, so a joined shader is often much smaller. A joined shader of 50 KB fails to build on a
 * Pixel 11's PowerVR driver, and its 17 KB parts build there; the final pass draws on every device
 * that the engine was tested on. A driver's failure can show as a lost context rather than an
 * error, so the cap holds before any build.
 */
export const GROUP_PIECES_CAP = 22 * 1024;
export const FOLD_PIECES_CAP = 8 * 1024;

/** The characters of WGSL that `builds` add, at most over the builds. */
function piecesSize(builds: PieceBuilds): number {
	let most = 0;
	for (const build of Object.values(builds)) {
		let size = 0;
		for (const item of build.wgsl?.items ?? build.glsl?.items ?? []) size += item.length;
		most = Math.max(most, size);
	}
	return most;
}

/** The characters of WGSL that pieces add to each host. */
function sizesOf(pieces: EffectPieces): PieceSizes {
	return { group: piecesSize(pieces.group), fold: piecesSize(pieces.fold) };
}

/** The levels of bloom's chain that an effect can read, from the narrowest to the widest. */
const BLOOM_LEVELS = 10;

/**
 * The level of bloom's chain that the effect's WGSL reads, or -1 for none. Throws E1213 when the
 * WGSL calls `effectBloom` and the options name no level, or the options name one and the WGSL
 * does not read it.
 */
function checkBloom(compiled: CompiledEffect, level: number | undefined, call: string): number {
	if (compiled.bloom) {
		if (level === undefined)
			throw new EngineError(
				'E1213',
				`${call}() got WGSL that calls effectBloom, without bloomLevel. Give the level of bloom's chain that the effect reads, a whole number from 0 to ${BLOOM_LEVELS - 1}.`,
			);
		if (!Number.isInteger(level) || level < 0 || level >= BLOOM_LEVELS)
			throw new EngineError(
				'E1213',
				`${call}() got ${level} for bloomLevel, which takes a whole number from 0 to ${BLOOM_LEVELS - 1}.`,
			);
		return level;
	}
	if (level !== undefined)
		throw new EngineError(
			'E1213',
			`${call}() got ${level} for bloomLevel, and the WGSL does not call effectBloom. Read the level with effectBloom(input.uv) to give the effect a level of bloom's chain.`,
		);
	return -1;
}

/** The numbers each type of uniform takes. */
const UNIFORM_FLOATS: Readonly<Record<UniformType, number>> = {
	f32: 1,
	i32: 1,
	u32: 1,
	vec2f: 2,
	vec3f: 3,
	vec4f: 4,
};

/** What a uniform of `type` takes, for an error. */
function takes(type: UniformType): string {
	const count = UNIFORM_FLOATS[type];
	if (count === 1) return type === 'f32' ? 'a number' : 'a whole number';
	return `an array of ${count} numbers${count === 3 ? ', or a color' : ''}`;
}

/** E1216 for a value that a uniform does not take. */
function wrongValue(uniform: EffectUniform, value: UniformValue, call: string): EngineError {
	return new EngineError(
		'E1216',
		`${call}() got ${JSON.stringify(value)} for the ${uniform.type} uniform ${uniform.name}; it takes ${takes(uniform.type)}.`,
	);
}

/**
 * Throws E1216 for a value that a uniform does not take: a number of another kind, an array of
 * another length or with an element that is not a finite number, or a color it cannot read.
 */
function checkUniform(uniform: EffectUniform, value: UniformValue, call: string): void {
	const count = UNIFORM_FLOATS[uniform.type];
	if (count === 1) {
		const whole = uniform.type !== 'f32';
		if (typeof value !== 'number' || !Number.isFinite(value) || (whole && !Number.isInteger(value)))
			throw wrongValue(uniform, value, call);
		if (uniform.type === 'u32' && value < 0) throw wrongValue(uniform, value, call);
		return;
	}
	if (uniform.type === 'vec3f' && !Array.isArray(value)) {
		if (hexValue(value as string | number) < 0) throw invalidColor(value, call, BRIGHTEST);
		return;
	}
	if (!Array.isArray(value) || value.length !== count) throw wrongValue(uniform, value, call);
	for (const n of value)
		if (typeof n !== 'number' || !Number.isFinite(n)) throw wrongValue(uniform, value, call);
}

/**
 * Writes a uniform's value into `out` at the uniform's offset. A `vec3f` takes an sRGB color too,
 * which becomes linear. Development builds check the value first. It allocates nothing: an array
 * goes in through the typed array's own copy, which reads no element into a number of its own.
 */
export function writeUniform(
	out: Float32Array,
	uniform: EffectUniform,
	value: UniformValue,
	call: string,
): void {
	if (DEV) checkUniform(uniform, value, call);
	const at = uniform.offset;
	if (typeof value === 'number') {
		out[at] = value;
		return;
	}
	if (Array.isArray(value)) {
		out.set(value, at);
		return;
	}
	writeLinearColor(out, value as ColorInput, call, at, BRIGHTEST);
}

/**
 * The sketch's custom effects in run order, and the custom tone curve, as the core draws them.
 */
export class EffectChain {
	/** The effects that run, in order. */
	private readonly chain: Effect[] = [];
	/** How many effects were added, which orders effects of the same order value. */
	private added = 0;
	/** The custom tone curve, which a fold holds: its first template and its pieces' size. */
	private curve: { readonly template: number; readonly sizes: PieceSizes } | undefined;
	/** The size of each compiled effect's or curve's pieces, found once. */
	private readonly sizes = new WeakMap<object, PieceSizes>();
	/** The joined shaders whose pipelines failed to build, whose effects draw alone. */
	private readonly failed = new Set<number>();

	constructor(
		private readonly core: CoreMemory,
		private readonly templates: ShaderTemplates,
		/** False when each effect draws in a pass of its own, as ?join=off asks. */
		private readonly join = true,
	) {}

	/** True while at least one effect runs. */
	get any(): boolean {
		return this.chain.length > 0;
	}

	/**
	 * Adds an effect and returns it. Throws E1215 for WGSL that the plugin did not compile as an
	 * effect, E1216 for a wrong uniform, E1203 for an order that is not a number, and E1213 when
	 * the most effects already run.
	 */
	add(options: EffectOptions, call: string): Effect {
		const compiled = compiledEffect(options?.wgsl, call);
		const order = options.order ?? 0;
		if (typeof order !== 'number' || !Number.isFinite(order))
			throw new EngineError('E1203', `${call}() got ${String(order)} for order.`);
		if (this.chain.length >= EFFECT_MAX)
			throw new EngineError(
				'E1213',
				`${call}() got effect ${this.chain.length + 1}, and at most ${EFFECT_MAX} effects run at once. Remove an effect first, or join effects that read only their own pixel into one WGSL function.`,
			);
		const uniforms = new Map(compiled.uniforms.map((u) => [u.name, u]));
		const bloomLevel = checkBloom(compiled, options.bloomLevel, call);
		const template = effectTemplate(this.templates, compiled);
		const effect = new Effect(
			template,
			compiled.depth,
			compiled.joins,
			bloomLevel,
			compiled.textures.length > 0 || compiled.bloom,
			this.sizesOf(compiled, compiled.pieces),
			uniforms,
			order,
			this.added,
		);
		const first = options.uniforms ?? {};
		for (const name in first) {
			const value = (first as Record<string, UniformValue | undefined>)[name];
			if (value !== undefined)
				writeUniform(effect.values, uniformOf(effect, name, call), value, call);
		}
		writeTextures(compiled, options.textures, effect.values, effect.textures, call);
		this.added++;
		let place = this.chain.length;
		while (place > 0 && (this.chain[place - 1] as Effect).order > order) place--;
		this.chain.splice(place, 0, effect);
		this.sendFrom(place, call);
		return effect;
	}

	/**
	 * Changes one uniform of a live effect, from the next frame on. Throws E1101 for an effect that
	 * was removed and E1216 for a wrong uniform. It allocates nothing.
	 */
	setUniform(effect: Effect, name: string, value: UniformValue, call: string): void {
		if (!(effect instanceof Effect))
			throw new EngineError('E1216', `${call}() got ${String(effect)}, which is not an effect.`);
		if (!effect.live)
			throw new EngineError('E1101', `${call}() got an effect that post.removeEffect() removed.`);
		writeUniform(effect.values, uniformOf(effect, name, call), value, call);
		this.send(effect, call);
	}

	/** Removes a live effect from the next frame on. An effect that was removed stays removed. */
	remove(effect: Effect, call: string): void {
		if (!(effect instanceof Effect))
			throw new EngineError('E1216', `${call}() got ${String(effect)}, which is not an effect.`);
		const place = this.chain.indexOf(effect);
		if (place < 0) return;
		this.chain.splice(place, 1);
		effect.place = -1;
		this.sendFrom(place, call);
	}

	/**
	 * Makes the final pass map HDR color with a custom tone curve, or with the built-in curves with
	 * `undefined`. Throws E1215 for WGSL that the plugin did not compile as a tone curve.
	 */
	setToneCurve(wgsl: CompiledWgsl | string | undefined, call: string): void {
		const { core } = this;
		if (wgsl === undefined) {
			core.check(core.glue.setToneCurve(0), call, undefined, true);
			this.curve = undefined;
			this.sendJoins(call);
			return;
		}
		if (typeof wgsl !== 'object' || wgsl?.kind !== 'toneCurve')
			throw new EngineError(
				'E1215',
				typeof wgsl === 'string'
					? `${call}() got a tone curve as text, which the null3D Vite plugin did not compile. Tag the WGSL with a /* wgsl */ comment, or import it from a .wgsl file.`
					: `${call}() got ${kindOf(wgsl)} for toneMapping, which takes a built-in curve's name or WGSL that declares fn toneCurve.`,
			);
		const curve = wgsl as CompiledToneCurve;
		const later = firstUse(curve.builds);
		const template = this.templates.of(
			curve,
			() => [
				{
					kind: 'final',
					variants: curve.variants,
					locations: [],
					textures: 0,
					pieces: curve.pieces,
					...later,
				},
				{ kind: 'finalBloom', variants: curve.variants, locations: [], textures: 0, ...later },
			],
			curve.builds,
		);
		core.check(core.glue.setToneCurve(template), call, undefined, true);
		this.curve = { template, sizes: this.sizesOf(curve, curve.pieces) };
		this.sendJoins(call);
	}

	/**
	 * Draws the effects of the joined shader of template `template` alone from now on, after its
	 * pipeline failed to build.
	 */
	dropJoin(template: number): void {
		if (this.failed.has(template)) return;
		this.failed.add(template);
		this.sendJoins('the joined effects');
	}

	/** The size of a compiled shader's pieces, found once. */
	private sizesOf(compiled: object, pieces: EffectPieces): PieceSizes {
		let sizes = this.sizes.get(compiled);
		if (!sizes) {
			sizes = sizesOf(pieces);
			this.sizes.set(compiled, sizes);
		}
		return sizes;
	}

	/**
	 * Tells the core how the effects join: each group, which starts with any effect and takes the
	 * effects after it that join while its pieces stay within the cap, and the last group's fold
	 * into the final pass, with the tone curve, while its pieces stay within the fold's cap. Each
	 * group and fold gets the template of its joined shader.
	 */
	private sendJoins(call: string): void {
		const { chain, core } = this;
		let place = 0;
		let last = 0;
		while (place < chain.length) {
			let end = place + 1;
			const first = chain[place] as Effect;
			let size = first.pieceSizes.group;
			while (this.join && !first.alone && end < chain.length) {
				const next = chain[end] as Effect;
				if (!next.joins || size + next.pieceSizes.group > GROUP_PIECES_CAP) break;
				size += next.pieceSizes.group;
				end++;
			}
			const template = end - place >= 2 ? this.joinedTemplate('effectGroup', place, end) : 0;
			core.check(core.glue.setEffectGroup(place, end - place, template), call, undefined, true);
			for (let inside = place + 1; inside < end; inside++)
				core.check(core.glue.setEffectGroup(inside, 0, 0), call, undefined, true);
			last = place;
			place = end;
		}
		let fold = 0;
		const folds = chain.slice(last).every((effect) => !effect.alone);
		if (this.join && chain.length > 0 && folds) {
			let size = this.curve?.sizes.fold ?? 0;
			for (let k = last; k < chain.length; k++) size += (chain[k] as Effect).pieceSizes.fold;
			if (size <= FOLD_PIECES_CAP) fold = this.joinedTemplate('effectFold', last, chain.length);
		}
		core.check(core.glue.setEffectFold(last, fold), call, undefined, true);
	}

	/**
	 * The template of the shader that joins the effects from place `from` up to `to`, in a group
	 * or, with the tone curve, in a fold. Its key names each effect's template at its place, which
	 * is its block's slot.
	 */
	private joinedTemplate(kind: 'effectGroup' | 'effectFold', from: number, to: number): number {
		const members = this.chain
			.slice(from, to)
			.map((effect, k) => ({ template: effect.template, slot: from + k }));
		const curve = kind === 'effectFold' ? this.curve?.template : undefined;
		const key = `${kind} ${members.map((m) => `${m.template}@${m.slot}`).join(' ')} ${curve ?? ''}`;
		const template = this.templates.ofKey(key, () => ({
			kind,
			variants: {},
			locations: [],
			textures: 0,
			members,
			curve,
		}));
		return this.failed.has(template) ? 0 : template;
	}

	/** Gives the core every effect from place `from` on, and drops the places after the last. */
	private sendFrom(from: number, call: string): void {
		const { chain } = this;
		for (let place = from; place < chain.length; place++) {
			const effect = chain[place] as Effect;
			effect.place = place;
			this.send(effect, call);
		}
		const { core } = this;
		core.check(core.glue.setEffect(chain.length, 0, 0), call, undefined, true);
		this.sendJoins(call);
	}

	/** Gives the core one effect at its place, with its uniforms and textures. */
	private send(effect: Effect, call: string): void {
		const { core } = this;
		writeEffectBlocks(core, effect.values, effect.textures);
		const level = effect.bloomLevel >= 0 ? (effect.bloomLevel + 1) << EFFECT_BLOOM_SHIFT : 0;
		const flags = (effect.depth ? EFFECT_DEPTH : 0) | level;
		core.check(core.glue.setEffect(effect.place, effect.template, flags), call, undefined, true);
	}
}

/**
 * Writes one effect's or full-screen pass's uniforms and texture handles into the core's blocks,
 * which the call after it takes. It writes through the memory's shared views, so it keeps no view
 * of its own and allocates nothing.
 */
export function writeEffectBlocks(
	core: CoreMemory,
	values: Float32Array,
	textures: Uint32Array,
): void {
	core.heap(Float32Array).set(values, core.glue.effectValues() / Float32Array.BYTES_PER_ELEMENT);
	core.heap(Uint32Array).set(textures, core.glue.effectTextures() / Uint32Array.BYTES_PER_ELEMENT);
}

/**
 * The fields that make a custom shader import its builds on first use, or none when the module
 * holds the builds itself.
 */
function firstUse(builds: BuildsLoader | undefined): { builds?: boolean; buildsSet?: number } {
	return builds === undefined ? {} : { builds: true, buildsSet: 0 };
}

/**
 * The template of a compiled effect, which an effect and a full-screen pass share: the effect
 * template's variants with the WGSL, and its textures in a second bind group.
 */
export function effectTemplate(templates: ShaderTemplates, compiled: CompiledEffect): number {
	return templates.of(
		compiled,
		() => [
			{
				kind: 'effect',
				bloom: compiled.bloom,
				variants: compiled.variants,
				locations: [],
				textures: compiled.textures.length,
				pieces: compiled.pieces,
				...firstUse(compiled.builds),
			},
		],
		compiled.builds,
	);
}

/**
 * Writes the handle of each texture that `compiled` declares from the `textures` option into
 * `handles`, and -1 into the float of `values` that holds the layer of each declared texture that
 * the option leaves out, so it samples as white. Throws E1216 for a name that the WGSL does not
 * declare, and for a value that is not a texture of one layer.
 */
export function writeTextures(
	compiled: CompiledEffect,
	given: Readonly<Record<string, Texture | undefined>> | undefined,
	values: Float32Array,
	handles: Uint32Array,
	call: string,
): void {
	const declared = compiled.textures;
	textureSlots(declared, given ?? {}, call).forEach((texture, slot) => {
		handles[slot] = texture?.handle ?? 0;
		if (!texture) values[(declared[slot] as { offset: number }).offset] = -1;
	});
}

/** The uniform `name` of an effect, or throws E1216. */
function uniformOf(effect: Effect, name: string, call: string): EffectUniform {
	const uniform = effect.uniforms.get(name);
	if (uniform) return uniform;
	const names = [...effect.uniforms.keys()].join(', ') || 'none';
	throw new EngineError(
		'E1216',
		`${call}() got ${name}, which is not a uniform of the effect's WGSL. Its uniforms: ${names}.`,
	);
}

/** What a value is, for an error. */
function kindOf(value: unknown): string {
	if (typeof value === 'object' && value !== null && 'kind' in value)
		return `compiled WGSL of the kind ${JSON.stringify((value as CompiledWgsl).kind)}`;
	return String(value);
}

/** An effect's compiled WGSL, or throws E1215 for WGSL that the plugin did not compile as one. */
function compiledEffect(wgsl: unknown, call: string): CompiledEffect {
	if (typeof wgsl === 'object' && wgsl !== null && (wgsl as CompiledWgsl).kind === 'effect')
		return wgsl as CompiledEffect;
	throw new EngineError(
		'E1215',
		typeof wgsl === 'string'
			? `${call}() got WGSL as text, which the null3D Vite plugin did not compile. Tag the WGSL with a /* wgsl */ comment, or import it from a .wgsl file.`
			: `${call}() got ${kindOf(wgsl)}, which is not an effect. An effect's WGSL declares fn effect(input: EffectInput) -> vec4f.`,
	);
}
