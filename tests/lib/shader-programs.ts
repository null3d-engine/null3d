// How many GLSL programs the generated shader modules hold, and which builds hold them, for the
// tests that size their work by it. Playwright loads every test file before it starts a server or a
// test, and the shaders test learns from this number how many parts its page compiles, so loading
// the modules there costs the runner gigabytes for one number. They are read as text instead, which
// costs a second and little memory: the shader build writes one key for each build, whose value
// opens with that build's permutation bits, and one `vertex:` stage for each program of it, and no
// source of these modules holds those lines, so the lines name the builds and count their programs.
// The check that holds the modules beside them needs the whole set, so it runs in a process of its
// own ([Test memory](../../.dev/tests.md)).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SHADERS, type ShaderVariants } from '../../packages/engine/src/generated/shaders.ts';
import {
	glslProgramsOf,
	inShaderSet,
	type ShaderSet,
	shaderOf,
	variantInShaderSet,
	variantOf,
} from '../pages/lib/shader-list.ts';

/** The folder the shader build writes its modules into. */
export const MODULE_DIR = join(import.meta.dirname, '../../packages/engine/src/generated');
/** The generated files that hold GLSL, by name: each names the targets it was built for. */
const GLSL_MODULE = /^shaders-.*glsl.*\.(js|ts)$/;
/** A build's key, as a module writes it, and the permutation bits that its value opens with. */
const BUILD_KEY = /^\t+([a-z][a-z0-9_]*): \{$/;
/** A shader's key, one level above its builds, which names the shader that a build belongs to. */
const SHADER_KEY = /^\t([a-z][a-z0-9_]*): \{$/;
/**
 * The export line of a module that holds one shader's builds alone: it names the shader, and its
 * builds follow without a shader key above them.
 */
const SHADER_EXPORT = /^export const SHADERS = \{ ([a-z][a-z0-9_]*): /m;
const PERMUTATION = /^\t+permutation: /;
/** One GLSL program's vertex stage, as the shader build writes it: one line for each program. */
const VERTEX_STAGE = /^\t+vertex: \{$/;
/** The key of a program, by its pipeline's name, on the line above its vertex stage. */
const PIPELINE_KEY = /^\t+([\w$]+): \{$/;
/** The GLSL programs of the main module, which is small enough to read as its own build. */
const MAIN_MODULE_PROGRAMS = glslProgramsOf(SHADERS);

/** The pipelines' names, each kept once. */
const pipelineNames = new Map<string, string>();

/**
 * One copy of a pipeline's name. A part of a string holds the whole string that it came from, so
 * names cut from the modules' text would hold all of that text, over a gigabyte.
 */
function kept(name: string): string {
	const held = pipelineNames.get(name);
	if (held !== undefined) return held;
	const copy = Buffer.from(name).toString();
	pipelineNames.set(copy, copy);
	return copy;
}

/**
 * The pipelines of each build of one module, one for each GLSL program, by build name, read from the
 * module's text. A module writes its builds one way when it holds a device's builds and another way
 * when it holds one shader's, so a build is named by its key whose value opens with its permutation
 * bits, whatever holds it.
 */
export function pipelinesOfModule(text: string): Map<string, string[]> {
	const lines = text.split('\n');
	const programs = new Map<string, string[]>();
	// A module of one shader's builds names it in an export line that comes after the builds.
	let shader = SHADER_EXPORT.exec(text)?.[1] ?? '';
	let build = '';
	for (let at = 0; at < lines.length; at++) {
		const line = lines[at] ?? '';
		const key = BUILD_KEY.exec(line);
		if (key && PERMUTATION.test(lines[at + 1] ?? '')) {
			build = `${shader}.${key[1] ?? ''}`;
			if (!programs.has(build)) programs.set(build, []);
		} else if (SHADER_EXPORT.test(line)) shader = SHADER_EXPORT.exec(line)?.[1] ?? shader;
		else if (SHADER_KEY.test(line)) shader = SHADER_KEY.exec(line)?.[1] ?? shader;
		else if (VERTEX_STAGE.test(line)) {
			const pipelines = programs.get(build) ?? [];
			programs.set(build, pipelines);
			pipelines.push(kept(PIPELINE_KEY.exec(lines[at - 1] ?? '')?.[1] ?? ''));
		}
	}
	return programs;
}

/** The generated files that hold shaders: the main module, its tables and every device module. */
const SHADER_FILE = /^shaders.*\.(js|ts)$/;

/**
 * The bytes of every generated file that holds shaders. A part of the shaders page downloads its
 * share of them, whatever its set holds.
 */
export function shaderFileBytes(): number {
	return readdirSync(MODULE_DIR)
		.filter((name) => SHADER_FILE.test(name))
		.reduce((sum, name) => sum + statSync(join(MODULE_DIR, name)).size, 0);
}

/** The modules' text, read once: the generated modules do not change while a process runs. */
let read: Map<string, Map<string, number>> | undefined;

/** The GLSL programs of each module, by module name and build name, read from the modules' text. */
export function glslVariantsByModule(): Map<string, Map<string, number>> {
	read ??= new Map(
		[...glslPipelinesByModule()].map(([name, builds]) => [
			name,
			new Map([...builds].map(([build, pipelines]) => [build, pipelines.length])),
		]),
	);
	return read;
}

/** The modules' pipelines, read once, as the counts above are. */
let pipelines: Map<string, Map<string, string[]>> | undefined;

/** The pipelines of each module's builds, by module name and build name, read from the modules' text. */
function glslPipelinesByModule(): Map<string, Map<string, string[]>> {
	pipelines ??= new Map(
		readdirSync(MODULE_DIR)
			.filter((name) => GLSL_MODULE.test(name))
			.map((name) => [name, pipelinesOfModule(readFileSync(join(MODULE_DIR, name), 'utf8'))]),
	);
	return pipelines;
}

/** The main module, whose builds a page that imports it holds already. */
export const MAIN_MODULE = 'shaders.ts';

/** The names of the GLSL programs that each module holds, the main module among them. */
export function glslProgramNamesByModule(): Map<string, string[]> {
	return new Map([
		[MAIN_MODULE, MAIN_MODULE_PROGRAMS.map(([name]) => name)],
		...[...glslPipelinesByModule()].map(
			([file, builds]) =>
				[
					file,
					[...builds].flatMap(([build, pipelines]) =>
						pipelines.map((pipeline) => `${build}.${pipeline}`),
					),
				] as [string, string[]],
		),
	]);
}

/** The builds of the engine, counted together, kept for the life of the process. */
let builds: ReadonlyMap<string, number> | undefined;

/** The GLSL programs of each build of the engine, by variant alone: the main module's, then each module's. */
export function glslProgramsByVariant(): ReadonlyMap<string, number> {
	if (builds) return builds;
	const programs = new Map<string, number>();
	const add = (build: string, count: number) =>
		programs.set(build, (programs.get(build) ?? 0) + count);
	for (const [name] of MAIN_MODULE_PROGRAMS) add(variantOf(name), 1);
	for (const variants of glslVariantsByModule().values())
		for (const [build, count] of variants) add(variantOf(build), count);
	builds = programs;
	return builds;
}

/** The build names of the engine, kept for the life of the process. */
let named: ReadonlyMap<string, number> | undefined;

/**
 * The GLSL programs of each build of the engine, by `shader.variant`: the main module's, then each
 * module's. A set that leaves out a feature's builds needs the shader's name, which the variant
 * alone does not give.
 */
export function glslProgramsByName(): ReadonlyMap<string, number> {
	if (named) return named;
	const programs = new Map<string, number>();
	const add = (build: string, count: number) =>
		programs.set(build, (programs.get(build) ?? 0) + count);
	for (const [name] of MAIN_MODULE_PROGRAMS) add(`${shaderOf(name)}.${variantOf(name)}`, 1);
	for (const variants of glslVariantsByModule().values())
		for (const [build, count] of variants) add(build, count);
	named = programs;
	return named;
}

/**
 * Every GLSL program of the engine. A build that several modules hold counts once for each of them,
 * because each part of the shaders page compiles its own share of the modules.
 */
export function glslProgramCount(): number {
	let programs = 0;
	for (const count of glslProgramsByVariant().values()) programs += count;
	return programs;
}

/** The generated files that hold builds, apart from the main module and the tables of loaders. */
const BUILD_MODULE = /^shaders-(?!.*-combos).*\.(js|ts)$/;

/** The tables of loaders for devices without half-precision floats. */
const COMBINED_TABLE = /^shaders-.*-combos(?!.*-half\.ts$).*\.ts$/;

/** A module that a table of loaders names. */
const TABLE_MODULE = /new URL\('\.\/shaders-/g;

/**
 * The modules that the parts of the shaders page download between them. A table that has no copy
 * for half-precision floats serves both kinds of device, so the page lists its modules twice, and
 * two parts check them.
 */
function modulesOfPage(): number {
	const files = readdirSync(MODULE_DIR);
	const names = new Set(files);
	const shared = files.filter(
		(name) => COMBINED_TABLE.test(name) && !names.has(name.replace(/\.ts$/, '-half.ts')),
	);
	return shared.reduce(
		(sum, name) =>
			sum + (readFileSync(join(MODULE_DIR, name), 'utf8').match(TABLE_MODULE)?.length ?? 0),
		files.filter((name) => BUILD_MODULE.test(name)).length,
	);
}

/** What part `part` of `parts` of the shaders page must download and compile, from the files alone. */
export interface PartShare {
	/** The module files that the part downloads. */
	modules: number;
	/** The GLSL programs that the part compiles, once it has downloaded `files`. */
	programsOf(files: ReadonlySet<string>): number;
}

/**
 * The share of part `part` (from 1) of `parts` of every shader. The page takes every `parts`-th
 * variant of the main module and every `parts`-th module file, starting at that part's place.
 */
export function shareOfPart(part: number, parts: number): PartShare {
	const mine = (_: unknown, i: number) => i % parts === part - 1;
	const own = Object.entries(SHADERS as Readonly<Record<string, ShaderVariants>>)
		.flatMap(([shader, variants]) =>
			Object.entries(variants).map(([variant, build]) => ({ [shader]: { [variant]: build } })),
		)
		.filter(mine)
		.flatMap(glslProgramsOf);
	return {
		modules: Math.ceil((modulesOfPage() - part + 1) / parts),
		programsOf(files) {
			const builds = new Map<string, number>();
			// Two modules of a part can hold one build, which the page then compiles once.
			for (const [name, variants] of glslVariantsByModule())
				if (files.has(name)) for (const [build, count] of variants) builds.set(build, count);
			let programs = own.length;
			for (const count of builds.values()) programs += count;
			return programs;
		},
	};
}

/** The name of a module of builds in the address of a file, or undefined for any other file. */
export function buildModuleOf(url: string): string | undefined {
	const name = new URL(url).pathname.split('/').pop() ?? '';
	return BUILD_MODULE.test(name) ? name : undefined;
}

/** The programs of each set, counted once: a plan counts them for every device it plans for. */
const counts = new Map<ShaderSet, number>();

/** The GLSL programs of one set of builds, which the parts of the shaders page share. */
export function glslProgramCountOf(set: ShaderSet): number {
	const counted = counts.get(set);
	if (counted !== undefined) return counted;
	let programs = 0;
	for (const [build, count] of glslProgramsByName()) if (inShaderSet(build, set)) programs += count;
	counts.set(set, programs);
	return programs;
}
