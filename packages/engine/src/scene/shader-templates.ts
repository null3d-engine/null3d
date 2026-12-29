// The render pipeline templates of the sketch's compiled WGSL. Custom materials, custom effects and
// custom tone curves each draw with templates of their own, from the first custom template up.
// One counter gives them out. Compiled WGSL of the same content shares its templates: the null3D
// Vite plugin gives each compiled shader a key of its content, on the dev server and in production
// builds alike, so a literal that a function evaluates on every call takes one template, and both
// builds build the same pipelines. The shaders of each template go to the thread that draws once,
// the first time a sketch uses the compiled WGSL. On the dev server, a hot update sends the new
// shaders under a hot update key to that key's templates, which the thread that draws swaps in.
//
// The thread that draws gets the builds of its GPU path only, so it never holds the other path's
// text. A custom material's builds load on first use, in sets by the permutation bits that a
// device fixes and by skinning; an effect's and a tone curve's take one set for each GPU path.
// When the sketch first uses a shader, this thread imports its first set and sends it on. The
// thread that draws asks for another set when a pipeline first needs one, and this thread imports
// that set then. It imports and sends each set of a template once.

import { DEV } from '../errors/checks';
import { messageOf } from '../errors/message';
import { SHADING_CUSTOM_FIRST } from '../generated/core';
import type { ShaderVariants } from '../generated/shaders';
import type { PieceBuilds, ShaderPiece } from '../gpu/effect-join';
import type { BuildFault, BuildsSender, CustomShader, ShaderSender } from '../shared/images';
import { importOnceMore } from '../shared/import-once-more';

/** The GPU path whose builds a page draws with. */
export type ShaderTarget = 'wgsl' | 'glsl';

/**
 * Imports a set of a compiled shader's builds that load on first use, by its permutation bits. On
 * the dev server, the fault in the WGSL can come in place of a build.
 */
export type BuildsLoader = (
	target: ShaderTarget,
	set: number,
) => Promise<ShaderVariants | BuildFault>;

/** The builds of `builds` that have output for `target`. */
function only<T extends { readonly wgsl: unknown; readonly glsl: unknown }>(
	builds: Readonly<Record<string, T>>,
	target: ShaderTarget,
): Record<string, T> {
	const kept: Record<string, T> = {};
	for (const name in builds) {
		const build = builds[name] as T;
		if (build[target] !== null) kept[name] = build;
	}
	return kept;
}

/** What the templates read of compiled WGSL, as the null3D Vite plugin gives it. */
export interface TemplateKeys {
	/** The key of the compiled shader's content. */
	readonly key?: string;
	/** On the dev server, the key that the plugin sends the WGSL's hot updates under. */
	readonly hot?: string;
}

/** The shaders of a hot update, and what loads the builds that they leave out. */
interface HotShaders {
	readonly shaders: readonly CustomShader[];
	readonly later: BuildsLoader | undefined;
}

/** The templates of the sketch's compiled WGSL, and the shaders that go with them. */
export class ShaderTemplates {
	/** The first template of each compiled WGSL that the sketch used. */
	private readonly firsts = new WeakMap<object, number>();
	/** The first template of the compiled WGSL of each content key. */
	private readonly keyed = new Map<string, number>();
	/** The content key and place that name each template to a pipeline list. */
	private readonly identities = new Map<number, { readonly key: string; readonly place: number }>();
	/** The stable name of each template, which a joined shader's key is built from. */
	private readonly names = new Map<number, string>();
	/** The template of each shader that the engine joins, by its key. */
	private readonly joined = new Map<string, number>();
	private next = SHADING_CUSTOM_FIRST;
	/** In development builds, the first template of the WGSL under each hot update key. */
	private readonly hotFirsts = new Map<string, number>();
	/** In development builds, what the last update under each hot update key brought. */
	private readonly hotShaders = new Map<string, HotShaders>();
	/** The import of each template's builds that load on first use. */
	private readonly later = new Map<number, BuildsLoader>();
	/** The sets of each template's builds that this thread imports or sent, by their bits. */
	private readonly sent = new Map<number, Set<number>>();

	/**
	 * `send` gives each template's shader to the thread that draws, with the builds of `target`, or
	 * of both paths without it. `sendBuilds` gives it the sets of builds that load on first use,
	 * from the set of `deviceSet`, the permutation bits that the device fixes, at a material's
	 * first use.
	 */
	constructor(
		private readonly send: ShaderSender = () => {},
		private readonly target?: ShaderTarget,
		private readonly sendBuilds: BuildsSender = () => {},
		private readonly deviceSet = 0,
	) {}

	/**
	 * The first template of `compiled`. The first call for its content key takes a template for
	 * each shader that `shaders` gives, in order, and sends each one to the thread that draws;
	 * compiled WGSL of the same key shares them. Compiled WGSL without a key, which a version of the
	 * plugin before content keys made, shares only with itself. On the dev server, WGSL of a new
	 * content under a hot update key that a hot update reached shares the key's templates, and the
	 * newest shaders under the key go first. `later` imports the sets of the builds of the shaders
	 * that load on first use: the first set of each starts to load at once.
	 */
	of(
		compiled: TemplateKeys & object,
		shaders: () => readonly CustomShader[],
		later?: BuildsLoader,
	): number {
		let first = this.firsts.get(compiled);
		if (first !== undefined) return first;
		const { key } = compiled;
		const hot = DEV ? compiled.hot : undefined;
		first = key === undefined ? undefined : this.keyed.get(key);
		// After a hot update, a module that runs again holds the new WGSL under the same hot update
		// key, and its materials take the key's templates, which hold the newest shaders.
		if (first === undefined && hot !== undefined && this.hotShaders.has(hot))
			first = this.hotFirsts.get(hot);
		if (first === undefined) {
			first = this.next;
			const newest = hot === undefined ? undefined : this.hotShaders.get(hot);
			const made = newest?.shaders ?? shaders();
			this.next += made.length;
			for (let k = 0; k < made.length; k++) {
				this.give(first + k, made[k] as CustomShader, key, k);
				this.names.set(first + k, key === undefined ? String(first + k) : `${key}#${k}`);
			}
			if (key !== undefined) this.keyed.set(key, first);
			if (hot !== undefined) this.hotFirsts.set(hot, first);
			this.loadLater(first, made, newest ? newest.later : later);
		}
		this.firsts.set(compiled, first);
		return first;
	}

	/**
	 * The template of a shader that the thread that draws joins from compiled WGSL, such as a
	 * group of effects, by a key that names what it joins. The first call for a key takes a
	 * template and sends `shader` to the thread that draws.
	 */
	ofKey(key: string, shader: () => CustomShader): number {
		let template = this.joined.get(key);
		if (template === undefined) {
			template = this.next++;
			this.give(template, shader(), key, 0);
			this.names.set(template, key);
			this.joined.set(key, template);
		}
		return template;
	}

	/**
	 * The stable name of `template` for a key that joins shaders: its content key and place, or its
	 * number for a shader without a content key. Two starts name the same shaders alike.
	 */
	nameOf(template: number): string {
		return this.names.get(template) ?? String(template);
	}

	/**
	 * In development builds, sends the shaders of a hot update under `key` to its templates, or
	 * keeps them for the first WGSL under the key that a sketch uses. The templates then no longer
	 * hold the content that their content keys name, so WGSL of that content that a sketch uses
	 * later, such as in a module that loads after the update, takes templates of its own. `later`
	 * loads the builds that the new shaders leave out.
	 */
	update(key: string, shaders: readonly CustomShader[], later?: BuildsLoader): void {
		if (!DEV) return;
		this.hotShaders.set(key, { shaders, later });
		const first = this.hotFirsts.get(key);
		if (first === undefined) return;
		for (const [content, template] of this.keyed)
			if (template === first) this.keyed.delete(content);
		for (let k = 0; k < shaders.length; k++) this.give(first + k, shaders[k] as CustomShader);
		this.loadLater(first, shaders, later);
	}

	/**
	 * Keeps `later`, which loads the builds that `shaders`, whose templates start at `first`, leave
	 * out, and forgets the sets that the templates' earlier shaders sent. The first set of each
	 * starts to load at once. A shader whose builds load one by one waits for the thread that draws,
	 * which alone knows the builds that its pipelines need.
	 */
	private loadLater(
		first: number,
		shaders: readonly CustomShader[],
		later: BuildsLoader | undefined,
	): void {
		for (let k = 0; k < shaders.length; k++) {
			const shader = shaders[k] as CustomShader;
			this.later.delete(first + k);
			this.sent.delete(first + k);
			if (!later || !shader.builds) continue;
			this.later.set(first + k, later);
			if (!(DEV && shader.words)) this.answer(first + k, shader.buildsSet ?? this.deviceSet);
		}
	}

	/**
	 * Imports the set `set` of the builds of `template` that load on first use, which the thread
	 * that draws asked for or which the template's first use sends, and sends it, or why it did not
	 * load. A set whose download failed is imported once more first. A set that this thread imports
	 * or sent already is not sent again. A set that arrives after a hot update of the template's
	 * shader belongs to the old shader, and goes nowhere.
	 */
	answer(template: number, set: number): void {
		let sent = this.sent.get(template);
		if (sent?.has(set)) return;
		if (!sent) {
			sent = new Set();
			this.sent.set(template, sent);
		}
		sent.add(set);
		const load = this.later.get(template);
		const { target } = this;
		if (!load || !target) {
			this.sendBuilds(template, set, 'the sketch holds no such builds');
			return;
		}
		const send = (builds: ShaderVariants | BuildFault | string) => {
			if (this.later.get(template) === load) this.sendBuilds(template, set, builds);
		};
		importOnceMore(() => load(target, set), 'the builds of a custom shader').then(
			send,
			(error: unknown) => send(messageOf(error)),
		);
	}

	/** Sends `shader` under `template`, with the builds and pieces of the page's GPU path. */
	private give(template: number, shader: CustomShader, key?: string, place?: number): void {
		if (key !== undefined) this.identities.set(template, { key, place: place ?? 0 });
		const identity = key !== undefined ? { key, place: place ?? 0 } : this.identities.get(template);
		const named =
			identity && (shader.key !== identity.key || shader.place !== identity.place)
				? { ...shader, ...identity }
				: shader;
		const { target } = this;
		if (!target) {
			this.send(template, named);
			return;
		}
		const { pieces, ...rest } = named;
		const piecesOf = (builds: PieceBuilds) => only<ShaderPiece>(builds, target);
		this.send(template, {
			...rest,
			variants: only(shader.variants, target),
			...(pieces && { pieces: { group: piecesOf(pieces.group), fold: piecesOf(pieces.fold) } }),
		});
	}
}
