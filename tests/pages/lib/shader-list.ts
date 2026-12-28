// Lists the GLSL programs and WGSL modules of a set of shaders, each with its name: for the shaders
// page, which compiles them, and for the tests and the runner, which give that page time for each
// program.
import type {
	GlslProgram,
	ShaderVariants,
} from '../../../packages/engine/src/generated/shaders.ts';

type Shaders = Readonly<Record<string, ShaderVariants>>;

/** Every variant of every shader, named `shader.variant`. */
function variantsOf(shaders: Shaders) {
	return Object.entries(shaders).flatMap(([shaderName, variants]) =>
		Object.entries(variants).map(
			([variantName, variant]) => [`${shaderName}.${variantName}`, variant] as const,
		),
	);
}

/** Every GLSL program, one per pipeline of each variant, named `shader.variant.pipeline`. */
export function glslProgramsOf(shaders: Shaders): (readonly [string, GlslProgram])[] {
	return variantsOf(shaders).flatMap(([name, variant]) =>
		Object.entries(variant.glsl ?? {}).map(
			([pipeline, program]) => [`${name}.${pipeline}`, program] as const,
		),
	);
}

/** Every WGSL module, one per variant, named `shader.variant`. */
export function wgslModulesOf(shaders: Shaders): (readonly [string, string])[] {
	return variantsOf(shaders).flatMap(([name, variant]) =>
		variant.wgsl ? [[name, variant.wgsl.source] as const] : [],
	);
}

/**
 * The sets of programs and modules that a shaders page can check: every one, those without the
 * coat and sheen bit, those with it, a sample of those with it, the builds of features that load
 * on first use, or a sample of those. The coat bit joins every other bit of the lit templates, so
 * its builds are about as many as all the others (D-147). The sample pairs it with the bits that
 * most materials draw with: shadows, row values, masks, normal maps' tangents, tone mapping, the
 * draw index and half precision. Safari cannot compile every first-use build inside its shard's
 * time, so it compiles a sample of those too (D-189).
 *
 * The sampled set holds the builds without the coat with both samples, so that the samples share
 * the parts of those builds. A part downloads its share of every module, so a sample in one part
 * of its own downloaded every module, which Safari on CI's Mac could not do inside the page's time.
 */
export const SHADER_SETS = [
	'all',
	'base',
	'coat',
	'coat-sample',
	'first-use',
	'first-use-sample',
	'sampled',
] as const;
export type ShaderSet = (typeof SHADER_SETS)[number];

/** The bit whose builds the base set leaves out. */
const SET_APART_BIT = 'coat_sheen';

/**
 * The bits whose builds load on first use, in a file of their own: the base set leaves them out,
 * since they are the builds that a page downloads only with the feature. The list extends with a
 * feature that adds one; the surfaces that read instances by index and the skins build with the
 * device's own files and stay in the base set.
 */
const FIRST_USE_BITS = ['translucency'];

/** The shaders that load on first use in files of their own, whose builds the base set leaves out. */
const FIRST_USE_SHADERS = [
	'subsurface',
	'subsurface_maps',
	'subsurface_blur',
	'subsurface_blur_ms',
];

/** The bits that a build of the coat sample may hold besides its own feature's. */
const SAMPLE_BITS = [
	'webgl2',
	'receive_shadows',
	'row_values',
	'alpha_mask',
	'vertex_tangent',
	'tone_map',
	'half',
	'draw_index',
];

/**
 * The bits that a build of the first-use sample may hold besides its own feature's. The sample must
 * fit one part of the shaders page, and the translucency builds join many bits, so it takes fewer:
 * the device's own bits with shadows, row values and half precision, alone and together.
 */
const FIRST_USE_SAMPLE_BITS = [
	'webgl2',
	'receive_shadows',
	'row_values',
	'tone_map',
	'half',
	'draw_index',
];

/**
 * The extension that the builds reading the draw index need to compile. A browser without it cannot
 * compile those builds at all, so the shaders page skips them and names this reason.
 */
export const MULTI_DRAW_EXTENSION = 'WEBGL_multi_draw';

/** The reason that the shaders page gives for a program it skipped, when the browser lacks the extension. */
export const NO_MULTI_DRAW = `no ${MULTI_DRAW_EXTENSION}`;

/** True for an entry that the shaders page skipped for the missing extension, as `name: reason`. */
export const skippedForNoMultiDraw = (entry: string) => entry.endsWith(`: ${NO_MULTI_DRAW}`);

/** The build a program or module name belongs to: `shader.variant`, with any pipeline after it. */
export const variantOf = (name: string) => name.split('.')[1] ?? '';

/** The shader a program or module name belongs to: `shader.variant`, with any pipeline after it. */
export const shaderOf = (name: string) => name.split('.')[0] ?? '';

/** True when the program or module named `shader.variant` belongs to a feature that loads on first use. */
function firstUseBuild(name: string): boolean {
	const bits = `_${variantOf(name)}_`;
	return (
		FIRST_USE_SHADERS.includes(shaderOf(name)) ||
		FIRST_USE_BITS.some((bit) => bits.includes(`_${bit}_`))
	);
}

/** True when `variant` holds only the device's bits and the given own bits. */
const sampledVariant = (
	variant: string,
	own: readonly string[],
	bits: readonly string[] = SAMPLE_BITS,
) =>
	[own, bits]
		.flat()
		.reduce((rest, bit) => rest.replace(`_${bit}_`, '_'), `_${variant}_`)
		.replace(/_+/g, '') === '';

/** The sets whose builds the sampled set holds. */
const SAMPLED_SETS: readonly ShaderSet[] = ['base', 'coat-sample', 'first-use-sample'];

/** True when the build named `variant` is in `set`; a set that needs the shader's name takes one. */
export function variantInShaderSet(variant: string, set: ShaderSet, name = ''): boolean {
	const bits = `_${variant}_`;
	const apart = bits.includes(`_${SET_APART_BIT}_`);
	switch (set) {
		case 'all':
			return true;
		case 'base':
			return !apart && !firstUseBuild(name);
		case 'coat':
			return apart;
		case 'coat-sample':
			return apart && sampledVariant(variant, [SET_APART_BIT]);
		case 'first-use':
			return !apart && firstUseBuild(name);
		case 'first-use-sample':
			return (
				!apart &&
				firstUseBuild(name) &&
				sampledVariant(variant, FIRST_USE_BITS, FIRST_USE_SAMPLE_BITS)
			);
		case 'sampled':
			return SAMPLED_SETS.some((part) => variantInShaderSet(variant, part, name));
	}
}

/** True when the program or module named `shader.variant`, with any pipeline after, is in `set`. */
export const inShaderSet = (name: string, set: ShaderSet): boolean =>
	variantInShaderSet(variantOf(name), set, name);

/**
 * The set of the shaders page that holds the chosen programs of `coverOf` alone. A page's part
 * downloads only the modules that hold them, by the list that the runner writes
 * (tests/lib/shader-cover.ts), so it is no share of `everyShader` as the sets above are.
 */
export const COVER_SET = 'cover';

/** Where the dev server gives one part of the cover, with `part` and `parts` in the query. */
export const COVER_URL = '/__null3d/shader-cover';

/** One generated module of the cover, and the programs that the page compiles from it. */
export interface CoverModule {
	/** The module's file, in the engine's folder of generated files. */
	file: string;
	/** The names of the programs, as `shader.variant.pipeline`. */
	programs: string[];
}

/** The parts of the cover, each with the modules that it downloads. */
export type CoverParts = CoverModule[][];

/** Bits in one word of a build's features. */
const WORD_BITS = 32;

/** How many bits of `word` are set. */
function bitCount(word: number): number {
	let n = word - ((word >>> 1) & 0x55555555);
	n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
	return Math.imul((n + (n >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/**
 * The parts of a build's name: the permutation bits that it names, of `bits` in the order of their
 * length, longest first, and what is left, which is the name of the manifest's own variant.
 */
function partsOfName(variant: string, bits: readonly string[]): string[] {
	const found: string[] = [];
	let rest = `_${variant}_`;
	for (const bit of bits)
		if (rest.includes(`_${bit}_`)) {
			found.push(bit);
			rest = rest.replace(`_${bit}_`, '_');
		}
	return [...found, `variant ${rest.replaceAll(/^_+|_+$/g, '')}`];
}

/**
 * What each build shows of the ways that builds join the parts `names`, as one bit for each way: a
 * bit for each two parts in each of the four ways that a build can hold or lack them, and one for
 * each three parts that it holds together.
 */
function waysShown(
	builds: readonly ReadonlySet<string>[],
	names: readonly string[],
): Uint32Array[] {
	const count = names.length;
	// A part's state is its place when a build holds it, and its place after all the parts when not.
	const states = 2 * count;
	let ways = 0;
	const pairAt = new Int32Array(states * states);
	for (let a = 0; a < states; a++) for (let b = a; b < states; b++) pairAt[a * states + b] = ways++;
	const threeAt = new Int32Array(count * count * count);
	for (let a = 0; a < count; a++)
		for (let b = a + 1; b < count; b++)
			for (let c = b + 1; c < count; c++) threeAt[(a * count + b) * count + c] = ways++;
	return builds.map((build) => {
		const words = new Uint32Array(Math.ceil(ways / WORD_BITS));
		const show = (way: number) => {
			words[way >> 5] = (words[way >> 5] as number) | (1 << (way & 31));
		};
		const held = names.flatMap((name, at) => (build.has(name) ? [at] : []));
		const own = [...held, ...names.flatMap((name, at) => (build.has(name) ? [] : [count + at]))];
		own.forEach((a, i) => {
			for (const b of own.slice(i)) show(pairAt[a * states + b] as number);
		});
		held.forEach((a, i) => {
			held.slice(i + 1).forEach((b, j) => {
				for (const c of held.slice(i + j + 2)) show(threeAt[(a * count + b) * count + c] as number);
			});
		});
		return words;
	});
}

/**
 * The programs of `programs` that together show every way that the shader builds join their bits,
 * at a small share of the compiles. Programs are named `shader.variant.pipeline`, and `bits` names
 * the permutation bits in lowercase. For each shader and each of its pipelines, the chosen programs
 * hold:
 * - each bit, and each pair of bits in each of the four ways that any build has them: both, one
 *   without the other, and neither;
 * - each three bits that any build has together, since a driver has refused a shader for three
 *   (.dev/driver-bugs.md);
 * - the build with the most bits, for a driver's limit on the size of a program.
 *
 * It reads names alone, so a new shader, variant or bit joins with the build that adds it. The
 * choice depends on the names and not on their order. Each step takes the build that shows the most
 * of what is still missing, so the set is small, though not the smallest.
 */
export function coverOf(programs: Iterable<string>, bits: readonly string[]): Set<string> {
	const longestFirst = [...bits].sort((a, b) => b.length - a.length);
	const groups = new Map<string, string[]>();
	for (const name of new Set(programs)) {
		const [shader, , pipeline] = name.split('.');
		const group = groups.get(`${shader}.${pipeline}`) ?? [];
		groups.set(`${shader}.${pipeline}`, group);
		group.push(name);
	}
	const chosen = new Set<string>();
	for (const group of groups.values()) {
		const builds = group
			.map((name) => ({ name, parts: new Set(partsOfName(variantOf(name), longestFirst)) }))
			.sort((a, b) => b.parts.size - a.parts.size || (a.name < b.name ? -1 : 1));
		const names = [...new Set(builds.flatMap(({ parts }) => [...parts]))].sort();
		const shown = waysShown(
			builds.map(({ parts }) => parts),
			names,
		);
		const missing = new Uint32Array(shown[0]?.length ?? 0);
		for (const words of shown)
			for (let i = 0; i < words.length; i++)
				missing[i] = (missing[i] as number) | (words[i] as number);
		// The build with the most bits comes first in the order, and is always taken.
		let take = 0;
		// What each build showed of the missing at its last count. It never grows, so a build whose
		// last count is no better than the best of this step needs no new one.
		const counts = new Array<number>(builds.length).fill(Number.POSITIVE_INFINITY);
		while (take >= 0) {
			chosen.add((builds[take] as { name: string }).name);
			const words = shown[take] as Uint32Array;
			for (let i = 0; i < words.length; i++)
				missing[i] = (missing[i] as number) & ~(words[i] as number);
			take = -1;
			let best = 0;
			for (let at = 0; at < builds.length; at++) {
				if ((counts[at] as number) <= best) continue;
				let count = 0;
				const own = shown[at] as Uint32Array;
				for (let i = 0; i < own.length; i++)
					count += bitCount((own[i] as number) & (missing[i] as number));
				counts[at] = count;
				if (count > best) {
					best = count;
					take = at;
				}
			}
		}
	}
	return chosen;
}

/**
 * The modules to download for the programs that the cover chose: `held` gives the programs of each
 * module, and a program that several modules hold comes from one of them, a module that another
 * program needs anyway where there is one. In the order of the files' names.
 */
export function coverModules(
	chosen: ReadonlySet<string>,
	held: ReadonlyMap<string, Iterable<string>>,
): CoverModule[] {
	const filesOf = new Map<string, string[]>();
	for (const [file, programs] of [...held].sort(([a], [b]) => (a < b ? -1 : 1)))
		for (const name of programs)
			if (chosen.has(name)) filesOf.set(name, [...(filesOf.get(name) ?? []), file]);
	const taken = new Map<string, string[]>();
	for (const [name, files] of [...filesOf].sort(
		([a, x], [b, y]) => x.length - y.length || (a < b ? -1 : 1),
	)) {
		const file = files.find((one) => taken.has(one)) ?? (files[0] as string);
		taken.set(file, [...(taken.get(file) ?? []), name]);
	}
	return [...taken]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([file, programs]) => ({ file, programs: programs.sort() }));
}

/**
 * Shares the cover's modules between `parts` pages, each module whole in one part: the modules with
 * the most programs first, each to the part with the fewest so far.
 */
export function coverPartsOf(modules: readonly CoverModule[], parts: number): CoverParts {
	const shares: CoverParts = Array.from({ length: parts }, () => []);
	const programs = new Array<number>(parts).fill(0);
	for (const module of [...modules].sort((a, b) => b.programs.length - a.programs.length)) {
		const part = programs.indexOf(Math.min(...programs));
		shares[part]?.push(module);
		programs[part] = (programs[part] as number) + module.programs.length;
	}
	return shares;
}
