// Compiled shaders' builds load on first use, as the engine's own shader files do. A custom
// material builds into every variant of the standard material on both GPU paths, and a device
// draws with a few of them: those of its GPU path and of the permutation bits that it fixes, the
// draw index on WebGL2 and tone mapping in the shader on the 8-bit path. A custom effect and a
// custom tone curve build into every variant of their template, and a device draws with those of
// its own path. So the module that holds a shader keeps none of its builds. The plugin puts them in
// virtual modules of its own. A material gets one for each GPU path, each value of those bits and
// the builds that skin in the vertex shader or the others: 4 sets for WebGPU and 8 for WebGL2. An
// effect or a tone curve gets one for each GPU path. Each set holds the builds of every shader of
// its kind in the module, with the text that they share once. A shader's value in the module gets
// a function that imports one set, which the engine calls when the shader is first used: for a
// material the set of its device at once, and the others when a pipeline needs one, such as the
// builds without tone mapping once bloom turns on, or those that skin for the first skinned mesh.
// A build of the project writes each set as a file of its own, which pages of other devices never
// download. The bundler never reads such a file: a set is data that no other module imports by
// name, and parsing, minifying and holding hundreds of megabytes of it cost the bundler gigabytes
// of memory. So the file holds the form that a minifier would give it. Custom shaders build without
// half precision, so the half bit, which splits the engine's own WebGPU modules, does not split
// these sets. A production build with a shader list compiles
// only the builds of the listed words, so a set holds those alone, and a set that is left with no
// build is not made. A material's value still names the bits of every build it has on both GPU
// paths, which tell the engine what it can draw. Each set keeps its packed module alone, not the
// full text of each build. An add-on package ships its shaders' sets beside its modules, built for
// every word; a production build with a list keeps the listed builds of each such set alone, and
// packs them again, so the text that only the dropped builds used goes too.
import { createHash, type Hash } from 'node:crypto';
import { LOAD_BUILDS, ShaderPack, type TextLiteral, unpackShaderModule } from './pack.ts';
import type { CompiledWgsl, EffectPieces, ShaderPiece, ShaderVariant } from './shader-types.ts';

/** The prefix of the virtual modules that hold sets of custom materials' builds. */
export const MATERIAL_BUILDS = 'virtual:null3d/builds/';

/**
 * The name or module id of a virtual module of builds, as Vite's hook filters match them. Its last
 * part names the kind, the GPU path, the set's bits and a hash of its builds, and gives a build's
 * file of the set its name, such as `material-glsl-3-<hash>.js` or `curve-wgsl-0-<hash>.js`.
 */
export const MATERIAL_BUILDS_ADDRESS =
	/^\0?virtual:null3d\/builds\/(?:material|effect|curve)-(?:wgsl|glsl)-\d+-[0-9a-f]+$/;

/**
 * The name of a set's module that a package ships beside the module of its shaders, such as
 * `water.wgsl-material-glsl-3-<hash>.js`, as the package build writes it.
 */
export const BUILD_SET_FILE = /-(?:material|effect|curve)-(?:wgsl|glsl)-\d+-[0-9a-f]{16}\.js$/;

/** The permutation bit of WebGL2 builds that read the draw index of a multi-draw. */
export const DRAW_INDEX = 1;
/** The permutation bit of builds that tone map in the shader, on the 8-bit path. */
export const TONE_MAP = 2;
/** The permutation bit of builds that skin in the vertex shader. */
export const SKIN = 64;
/** The permutation bit of builds that do their color math at half precision. */
export const HALF = 8192;

/** A GPU path, as a build's field of its output names it. */
type Target = 'wgsl' | 'glsl';

/** The GPU paths, in the order that a build takes them. */
const TARGETS: readonly Target[] = ['wgsl', 'glsl'];

/** The permutation bits that a device of each GPU path fixes, which split its builds into sets. */
const FIXED: Readonly<Record<Target, number>> = { wgsl: TONE_MAP, glsl: TONE_MAP | DRAW_INDEX };

/** The builds of one custom material, by name. */
type Builds = Readonly<Record<string, ShaderVariant>>;

/** Each value of the bits of `mask`, from 0 up. */
function valuesOf(mask: number): number[] {
	let values = [0];
	for (let bit = 1; bit <= mask; bit <<= 1)
		if (mask & bit) values = values.flatMap((value) => [value, value | bit]);
	return values;
}

/**
 * The builds of `builds` with output for `target` in the set `set`: those whose skinning bit and
 * fixed bits are the set's. A build without a fixed bit belongs to the set with the bit too, when
 * no twin of it has the bit, such as a shadow caster's build, which never tone maps. Each build
 * keeps only its output for `target`.
 */
export function buildsOfSet(builds: Builds, target: Target, set: number): Builds {
	const fixed = FIXED[target];
	const permutations = new Set<number>();
	for (const build of Object.values(builds))
		if (build[target] !== null) permutations.add(build.permutation);
	const picked: Record<string, ShaderVariant> = {};
	for (const [name, build] of Object.entries(builds)) {
		const output = build[target];
		const p = build.permutation;
		if (output === null || (p & SKIN) !== (set & SKIN)) continue;
		let fits = true;
		for (let bit = 1; bit <= fixed && fits; bit <<= 1)
			if (fixed & bit && (p & bit) !== (set & bit))
				fits = (p & bit) === 0 && !permutations.has(p | bit);
		if (!fits) continue;
		picked[name] = {
			permutation: p,
			wgsl: target === 'wgsl' ? build.wgsl : null,
			glsl: target === 'glsl' ? build.glsl : null,
		};
	}
	return picked;
}

/** The sets of a GPU path: each value of its fixed bits, without and with skinning. */
export function setsOf(target: Target): number[] {
	return valuesOf(FIXED[target] | SKIN).sort((x, y) => x - y);
}

/** The OR of every build's permutation bits, which tells the engine what the material can draw. */
function permutationsOf(builds: Builds): number {
	let bits = 0;
	for (const build of Object.values(builds)) bits |= build.permutation;
	return bits;
}

/** A kind of compiled WGSL whose builds load on first use. */
export type BuildKind = 'material' | 'effect' | 'toneCurve';

/** One shader of a module whose builds load on first use. */
export interface BuildSource {
	/** The shader's kind, which keeps the sets of one kind apart from another's. */
	readonly kind: BuildKind;
	/** The shader's builds, by name. */
	readonly variants: Builds;
}

/**
 * The kinds whose builds take a set for each GPU path alone, without the bits that pick a set, and
 * the prefix of each set's file name.
 */
const LATER_KINDS = [
	['effect', 'effect'],
	['toneCurve', 'curve'],
] as const;

/** True for a kind of compiled WGSL whose builds load on first use. */
function isBuildKind(kind: string): kind is BuildKind {
	return kind === 'material' || kind === 'effect' || kind === 'toneCurve';
}

/** The content key of each compiled shader that this process gave one, by the shader. */
const contentKeys = new WeakMap<CompiledWgsl, string>();

/**
 * The key of a compiled shader's content: a hash of its records and every build's text. WGSL that
 * compiles to the same shader gets the same key, on the dev server and in a production build
 * alike, and the engine shares templates by it. It hashes each shader once. A material's builds
 * hold tens of megabytes, mostly the same few texts again and again, so the hash takes each text
 * as it is, without joining them, and each long text once.
 */
export function shaderKey(shader: CompiledWgsl): string {
	let key = contentKeys.get(shader);
	if (key === undefined) {
		const hash = createHash('sha256');
		hashValue(hash, shader, new Map());
		key = hash.digest('base64url').slice(0, 22);
		contentKeys.set(shader, key);
	}
	return key;
}

/** The shortest text that a shader's hash takes once, and names by its number after that. */
const REPEATED_TEXT = 1024;

/**
 * Gives `value` to `hash` in pieces that tell every value apart: a text with its length, an array
 * with its length and items, an object with its members in order, and any other value as its JSON.
 * A long text that `texts` numbered already goes as its number. A member that JSON leaves out, such
 * as an undefined one, is left out here too, so a shader that the cache read and the same shader
 * from the compiler hash alike.
 */
function hashValue(hash: Hash, value: unknown, texts: Map<string, number>): void {
	if (typeof value === 'string') {
		if (value.length >= REPEATED_TEXT) {
			const seen = texts.get(value);
			if (seen !== undefined) {
				hash.update(`#${seen};`);
				return;
			}
			texts.set(value, texts.size);
		}
		hash.update(`"${value.length}:`);
		hash.update(value);
	} else if (Array.isArray(value)) {
		hash.update(`[${value.length}`);
		for (const item of value) hashValue(hash, isLeftOut(item) ? null : item, texts);
	} else if (typeof value === 'object' && value !== null) {
		hash.update('{');
		for (const [name, member] of Object.entries(value)) {
			if (isLeftOut(member)) continue;
			hashValue(hash, name, texts);
			hashValue(hash, member, texts);
		}
		hash.update('}');
	} else {
		hash.update(`${JSON.stringify(value) ?? 'null'};`);
	}
}

/** True for a value that JSON leaves out of an object. */
function isLeftOut(value: unknown): boolean {
	return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

/** The shaders of one module whose builds go to sets, in the order that the module holds them. */
export class ModuleBuilds {
	readonly sources: BuildSource[] = [];
	/** How many shaders of each kind the module gave, which numbers their records in a set. */
	private readonly counts = new Map<BuildKind, number>();

	/**
	 * `glsl` false keeps the WebGPU path alone: each shader loses its WebGL2 builds and pieces
	 * before it is packed, so their text reaches neither the module nor a set of builds.
	 */
	constructor(private readonly glsl = true) {}

	/**
	 * The JavaScript expression of `shader` in a module that `pack` packs, as `ShaderPack.value`
	 * gives it, with the key of its content. The value of a shader whose builds load on first use
	 * keeps none: it gets a function that imports a set.
	 */
	value(pack: ShaderPack, shader: CompiledWgsl, hot?: string): string {
		const kept = this.glsl ? shader : withoutGlsl(shader);
		const key = shaderKey(kept);
		const kind = kept.kind;
		const variants = isBuildKind(kind)
			? (kept as { readonly variants?: Builds }).variants
			: undefined;
		if (variants === undefined || Object.keys(variants).length === 0)
			return pack.value({ ...kept, key }, hot);
		const index = this.counts.get(kind as BuildKind) ?? 0;
		this.counts.set(kind as BuildKind, index + 1);
		this.sources.push({ kind: kind as BuildKind, variants });
		// An effect's pieces reach the thread that draws. An effect that reads the pixels beside its
		// own joins a host as the first member of a group or of the fold. The shader build gives no
		// pieces to an effect that declares textures or reads bloom's chain, which draws its own pass.
		const permutations =
			(kept as { readonly permutations?: number }).permutations ?? permutationsOf(variants);
		return pack.value({ ...kept, key, variants: {}, permutations }, hot, index, kind as BuildKind);
	}
}

/** One set of a module's builds that load on first use, as its own module carries them. */
export interface BuildSet {
	/** The module's name, which tells the set's builds apart from a build of other ones. */
	readonly name: string;
	/** The kind, the GPU path and the permutation bits of the set, as the engine names it:
	 * `"material wgsl 2"`. */
	readonly key: string;
	/**
	 * The code of the set's module: the builds of each shader of the module that the set serves,
	 * packed with the text that they share once.
	 */
	readonly code: string;
	/** The permutation word of each build that the set holds. */
	readonly words: readonly number[];
}

/** The builds of `variants` that the GPU path `target` draws, and no output for the other path. */
function onlyTarget(variants: Builds, target: Target): Builds {
	const kept: Record<string, ShaderVariant> = {};
	for (const [name, build] of Object.entries(variants)) {
		if (build[target] === null) continue;
		kept[name] = {
			permutation: build.permutation,
			wgsl: target === 'wgsl' ? build.wgsl : null,
			glsl: target === 'glsl' ? build.glsl : null,
		};
	}
	return kept;
}

/** The builds of `variants` for the WebGPU path alone: those with no WebGPU output go. */
function webgpuOnly(variants: Builds): Builds {
	return onlyTarget(variants, 'wgsl');
}

/** The pieces of `pieces` without their WebGL2 additions. */
function withoutGlslPieces(pieces: EffectPieces): EffectPieces {
	const strip = (group: Readonly<Record<string, ShaderPiece>>): Record<string, ShaderPiece> =>
		Object.fromEntries(
			Object.entries(group).map(([name, piece]) => [name, { ...piece, glsl: null }]),
		);
	return { group: strip(pieces.group), fold: strip(pieces.fold) };
}

/**
 * The compiled WGSL of `shader` with every build and piece of the WebGL2 path removed, for a build
 * that ships WebGPU alone: a whole shader keeps no WebGL2 variant, a material keeps no GLSL
 * variants, and an effect or a tone curve keeps no GLSL pieces. The text of the other path then
 * never reaches the module or a set that the build writes.
 */
export function withoutGlsl(shader: CompiledWgsl): CompiledWgsl {
	switch (shader.kind) {
		case 'shader':
			return { ...shader, webgl2: null };
		case 'material':
			return { ...shader, variants: webgpuOnly(shader.variants) };
		case 'effect':
		case 'toneCurve':
			return {
				...shader,
				variants: webgpuOnly(shader.variants),
				pieces: withoutGlslPieces(shader.pieces),
			};
		case 'skyLayer':
			return {
				...shader,
				variants: webgpuOnly(shader.variants),
				map: webgpuOnly(shader.map),
			};
	}
}

/** The builds of the shaders of `kind` in `sources`, in the module's order. */
function variantsOf(sources: readonly BuildSource[], kind: BuildKind): Builds[] {
	return sources.filter((source) => source.kind === kind).map((source) => source.variants);
}

/**
 * The set of `records`, named after its bits and a hash of its module. The set keeps the packed
 * module alone, so the full text of each build goes once the set is made.
 */
function setOf(
	bits: string,
	key: string,
	records: readonly Builds[],
	literal: TextLiteral | undefined,
): BuildSet {
	const code = setModule(records, literal);
	const digest = createHash('sha256').update(code).digest('hex').slice(0, 16);
	const words = records.flatMap((record) =>
		Object.values(record).map((build) => build.permutation),
	);
	return { name: `${bits}-${digest}`, key, code, words };
}

/**
 * The sets that hold `sources`' builds: for a material one for each GPU path and value of its fixed
 * bits, and for an effect or a tone curve one for each GPU path. Each set holds the builds of every
 * shader of its kind that the set serves. With `glsl` false, the sets of the WebGL2 path are left
 * out, for a build that ships WebGPU alone. `literal` gives the sets' JSON text its form.
 */
export function buildSets(
	sources: readonly BuildSource[],
	glsl = true,
	literal?: TextLiteral,
): BuildSet[] {
	const sets: BuildSet[] = [];
	for (const target of glsl ? TARGETS : (['wgsl'] as const)) {
		const materials = variantsOf(sources, 'material');
		if (materials.length > 0)
			for (const set of setsOf(target)) {
				const records = materials.map((variants) => buildsOfSet(variants, target, set));
				if (records.every((record) => Object.keys(record).length === 0)) continue;
				sets.push(
					setOf(`material-${target}-${set}`, `material ${target} ${set}`, records, literal),
				);
			}
		for (const [kind, prefix] of LATER_KINDS) {
			const shaders = variantsOf(sources, kind);
			if (shaders.length === 0) continue;
			const records = shaders.map((variants) => onlyTarget(variants, target));
			if (records.every((record) => Object.keys(record).length === 0)) continue;
			sets.push(setOf(`${prefix}-${target}-0`, `${kind} ${target} 0`, records, literal));
		}
	}
	return sets;
}

/** The code of the module that holds one set of builds, with its JSON text in `literal`'s form. */
export function setModule(records: readonly Builds[], literal?: TextLiteral): string {
	const pack = new ShaderPack(literal);
	return `export default ${pack.value(records)};\n${pack.unpacker()}`;
}

/**
 * The code of the set's module `text`, from the file `file`, with the builds whose permutation word
 * `keep` takes alone, packed again as `setModule` writes it. Undefined when the set keeps every
 * build, or when the module holds a compiled shader rather than a set. Throws when the text is not
 * in the form that the plugin packs a set in, so a build never ships a set that it misread.
 */
export function listedSetModule(
	text: string,
	file: string,
	keep: (permutation: number) => boolean,
): string | undefined {
	const what = 'keep the listed builds of';
	let dropped = false;
	// The records are narrowed before their text is built, so no dropped build's text is built.
	const [kept] = unpackShaderModule(text, file, what, (shaders) => {
		const records = shaders[0];
		if (shaders.length !== 1 || !Array.isArray(records)) return [];
		const narrowed = records.map((record: unknown) => {
			if (record === null || typeof record !== 'object')
				throw new Error(`null3D cannot ${what} ${file}: a record of the set is not an object.`);
			const builds: Record<string, unknown> = {};
			for (const [name, build] of Object.entries(record)) {
				const permutation = (build as { permutation?: unknown } | null)?.permutation;
				if (typeof permutation !== 'number')
					throw new Error(`null3D cannot ${what} ${file}: the build ${name} names no word.`);
				if (keep(permutation)) builds[name] = build;
				else dropped = true;
			}
			return builds;
		});
		return dropped ? [narrowed] : [];
	});
	return kept === undefined ? undefined : setModule(kept as Builds[]);
}

/** The expression that imports the module at `address`. */
export function importOf(address: string): string {
	return `import(${JSON.stringify(address)})`;
}

/**
 * The function that imports the set of builds that a shader needs when the engine first needs it,
 * or nothing for a module without sets. `load` gives the expression that imports each set: of a
 * virtual module on the dev server, of a file beside the module in a packed package, and of the
 * file that a build writes.
 */
export function loadBuilds(sets: readonly BuildSet[], load: (name: string) => string): string {
	if (sets.length === 0) return '';
	const loaders = sets.map(({ name, key }) => `${JSON.stringify(key)}: () => ${load(name)}`);
	return `
function ${LOAD_BUILDS}(kind, target, set) {
	const load = {
		${loaders.join(',\n\t\t')},
	}[kind + ' ' + target + ' ' + set];
	return load ? load() : Promise.resolve({ default: [] });
}
`;
}

/** The sets of custom shaders' builds that the dev server serves, by each set's virtual module. */
export class MaterialBuilds {
	/** The code of each set's module, by its name. */
	private readonly sets = new Map<string, string>();
	/** The names of the sets of each module, so a module's new compile drops its old sets. */
	private readonly owners = new Map<string, Set<string>>();

	/**
	 * The code that ends module `file`, whose shaders `builds` holds: the function that imports
	 * each set, or nothing for a module without such shaders. The sets of the module's previous
	 * compile go, unless another module has the same.
	 */
	finish(file: string, builds: ModuleBuilds): string {
		const sets = buildSets(builds.sources);
		const names = new Set(sets.map((set) => set.name));
		for (const set of sets) this.sets.set(set.name, set.code);
		const before = this.owners.get(file);
		if (names.size > 0) this.owners.set(file, names);
		else this.owners.delete(file);
		for (const name of before ?? [])
			if (!names.has(name) && !this.owned(name)) this.sets.delete(name);
		return loadBuilds(sets, (name) => importOf(`${MATERIAL_BUILDS}${name}`));
	}

	/** The code of the virtual module `id`, or undefined for a module that this plugin did not name. */
	module(id: string): string | undefined {
		return this.sets.get(id.slice(id.lastIndexOf('/') + 1));
	}

	/** True when a module's current compile has the set named `name`. */
	private owned(name: string): boolean {
		for (const names of this.owners.values()) if (names.has(name)) return true;
		return false;
	}
}
