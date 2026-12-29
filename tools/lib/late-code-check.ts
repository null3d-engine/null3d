// Checks that the code that the shaders take on first use fits every built shader that it goes into:
// the soft edges of shadows, and the parts that few scenes draw. The engine joins both as text on the
// page, by the names of the functions there (`packages/engine/src/gpu/sun-joiner.ts` and
// `part-joiner.ts`), so an edit of the shader library that no longer fits must stop the shader build,
// not leave a page without them. It also refuses a joined shader that reads a resource its joined
// functions read and does not declare, such as the light tables of the clouds' shadows. The shader
// build runs this file after it writes the modules, and a unit test runs the same check on one small
// module of each kind.
// An imported module stays in memory until its process ends, and the modules hold gigabytes, so the
// check reads them in runs of its own file, one after another, each with a small share of them.
//   bun tools/lib/late-code-check.ts [folder of the modules] [first module] [count of modules]
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
	GlslStage,
	ShaderVariants,
	WgslShader,
} from '../../packages/engine/src/generated/shaders';
import {
	type JoinedPart,
	PART_FUNCTIONS,
	type PartJoiner,
	partJoiner,
} from '../../packages/engine/src/gpu/part-joiner';
import {
	CONSTANT,
	FUNCTION,
	itemsOf,
	resourcesOf,
	STRUCT,
} from '../../packages/engine/src/gpu/shader-text';
import { type SunJoiner, sunJoiner } from '../../packages/engine/src/gpu/sun-joiner';

/** The joiners of one GPU path. */
export interface Joiners {
	readonly soft: SunJoiner;
	readonly parts: PartJoiner;
	/** Every read that a joined shader must declare the name of: the parts' functions and the rest. */
	readonly reads: ReadonlyMap<string, RegExp>;
}

const PARTS = Object.keys(PART_FUNCTIONS) as JoinedPart[];

/** The modules that hold the soft edges and the parts themselves. */
const JOIN_MODULE = /^shaders-(sun-join|object-parts)-(wgsl|glsl)\.ts$/;
/** Every other module of builds. */
const MODULE = /^shaders-.*\.(ts|js)$/;
/** A read of the sun's shadow or a lamp's. */
const READS_SUN = /\b(?:sun_shadow|light_shadow)\w*\(/;
/** A call of the soft-edge functions themselves, which a shader compiled with them already holds. */
const HAS_SOFT = /\b(?:sun_soft_|lamp_soft_)\w*\(/;
/** The start of the names that only the soft edges have. */
const OWN_NAME = /\b(?:sun_soft_|SunSoft|SUN_SOFT_)\w*/;
/** The builds that ship them: the volumetric fog's under clouds, which no join reaches. */
const OF_CLOUDS = /_cloud_fog\b/;

/** The names of the modules in `folder` that hold builds, without those that a join reads. */
export function builtModules(folder: string): string[] {
	return readdirSync(folder)
		.filter((name) => MODULE.test(name) && !name.endsWith('.d.ts') && !JOIN_MODULE.test(name))
		.sort();
}

/** The functions, structs, constants and resources that a shader's text declares. */
function declared(source: string, target: 'wgsl' | 'glsl'): Set<string> {
	return new Set([
		...[FUNCTION, STRUCT, CONSTANT].flatMap((kind) => [...itemsOf(source, kind).keys()]),
		...resourcesOf(source, target).map(({ name }) => name),
	]);
}

/** The read of each name that the parts' text declares: a call, for a function. */
function readsOf(source: string, target: 'wgsl' | 'glsl'): Map<string, RegExp> {
	const functions = itemsOf(source, FUNCTION);
	return new Map(
		[...declared(source, target)].map((name) => [
			name,
			// A shader can hold a local variable with a function's name, which reads nothing.
			new RegExp(functions.has(name) ? `\\b${name}\\(` : `\\b${name}\\b`),
		]),
	);
}

/** What a shader joined with parts lacks or declares twice, of the names in the parts' file. */
function partProblems(
	source: string,
	target: 'wgsl' | 'glsl',
	reads: ReadonlyMap<string, RegExp>,
): string[] {
	const held = declared(source, target);
	const functions = [...source.matchAll(FUNCTION)].map((match) => match[1] as string);
	return [
		...[...reads]
			.filter(([name, read]) => !held.has(name) && read.test(source))
			.map(([name]) => `it reads ${name} and does not declare it`),
		...functions
			.filter((name, at) => functions.indexOf(name) !== at)
			.map((name) => `it declares ${name} twice`),
	];
}

/** The joiners from the modules in `folder`. */
export async function joinersOf(folder: string): Promise<{ wgsl: Joiners; glsl: Joiners }> {
	const load = async <T>(name: string, target: 'wgsl' | 'glsl'): Promise<T> => {
		const file = join(folder, `shaders-${name}-${target}.ts`);
		if (!existsSync(file)) throw new Error(`the shader build wrote no ${file}`);
		return ((await import(file)) as { SHADERS: T }).SHADERS;
	};
	const of = async (target: 'wgsl' | 'glsl'): Promise<Joiners> => {
		const { sun_join } = await load<{ sun_join: ShaderVariants }>('sun-join', target);
		const { object_parts } = await load<{ object_parts: ShaderVariants }>('object-parts', target);
		const [build] = Object.values(object_parts);
		const text = target === 'wgsl' ? build?.wgsl?.source : build?.glsl?.main?.fragment.source;
		return {
			soft: sunJoiner(target, sun_join),
			parts: partJoiner(target, object_parts),
			reads: readsOf(text ?? '', target),
		};
	};
	return { wgsl: await of('wgsl'), glsl: await of('glsl') };
}

/** Joins the code on first use into each shader below `value` that takes some. */
function joinBelow(
	value: unknown,
	path: string,
	joiners: { wgsl: Joiners; glsl: Joiners },
	faults: string[],
): number {
	if (!value || typeof value !== 'object') return 0;
	const { source, textures } = value as Partial<WgslShader & GlslStage>;
	if (typeof source !== 'string') {
		let joined = 0;
		for (const [name, part] of Object.entries(value))
			joined += joinBelow(part, `${path} ${name}`, joiners, faults);
		return joined;
	}
	const own = !OF_CLOUDS.test(path) && OWN_NAME.exec(source);
	if (own) faults.push(`${path} ships ${own[0]}, which only the soft edges may hold`);
	// A build that already holds the soft-edge functions (the cloud fog's own build) needs no join.
	const soft = READS_SUN.test(source) && !HAS_SOFT.test(source);
	const { parts } = textures ? joiners.glsl : joiners.wgsl;
	const fitting = PARTS.filter((name) => parts.fits(name, source));
	if (!READS_SUN.test(source) && fitting.length === 0) return 0;
	const said = (what: string, join: () => readonly string[]) => {
		try {
			for (const problem of join()) faults.push(`${path}: ${what} not fit a shader: ${problem}`);
		} catch (error) {
			faults.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
		}
	};
	// The soft edges join a shader as it ships, and after every part.
	const soften = (from: string | GlslStage) => {
		if (!soft) return;
		said('the soft shadow edges do', () => {
			if (typeof from === 'string') return joiners.wgsl.soft.problems(joiners.wgsl.soft.join(from));
			const joined = joiners.glsl.soft.joinStage(from);
			return joiners.glsl.soft.problems(joined.source, joined.textures, joined.uniformBlocks);
		});
	};
	soften(textures ? (value as GlslStage) : source);
	if (fitting.length === 0) return 1;
	let text = source;
	let stage = value as GlslStage;
	for (const name of fitting)
		said(`the part ${name} does`, () => {
			if (textures) {
				stage = joiners.glsl.parts.joinStage(name, stage);
				return partProblems(stage.source, 'glsl', joiners.glsl.reads);
			}
			text = joiners.wgsl.parts.join(name, text).source;
			return partProblems(text, 'wgsl', joiners.wgsl.reads);
		});
	soften(textures ? stage : text);
	return 1;
}

/**
 * Checks the builds of the module `name` in `folder`, and returns how many of them take code on
 * first use. It throws when some of it does not fit one of them.
 */
export async function checkJoins(
	folder: string,
	name: string,
	joiners: { wgsl: Joiners; glsl: Joiners },
): Promise<number> {
	const faults: string[] = [];
	const joined = joinBelow(await import(join(folder, name)), name, joiners, faults);
	if (faults.length > 0)
		throw new Error(
			`${faults.length} built shaders cannot take code that loads on first use. The joins find functions of the shader library by name, so a renamed or changed function there must keep its SUN_JOIN or OBJECT_PARTS form in step with the plain one:\n${faults.slice(0, 5).join('\n')}`,
		);
	return joined;
}

/** The modules that one run reads, which bounds its memory. */
const MODULES_PER_RUN = 250;

/** Checks `count` modules of `folder` from the one at `first`, and prints how many builds take code. */
async function checkRun(folder: string, first: number, count: number): Promise<void> {
	const joiners = await joinersOf(folder);
	let joined = 0;
	for (const name of builtModules(folder).slice(first, first + count))
		joined += await checkJoins(folder, name, joiners);
	console.log(joined);
}

/** Checks every module of `folder` in runs of their own, and returns how many builds take code. */
function checkAll(folder: string): number {
	let joined = 0;
	for (let first = 0; first < builtModules(folder).length; first += MODULES_PER_RUN) {
		const run = [import.meta.path, folder, String(first), String(MODULES_PER_RUN)];
		const { status, error, stdout } = spawnSync(process.execPath, run, {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'inherit'],
		});
		if (error) throw error;
		if (status !== 0) process.exit(status ?? 1);
		joined += Number(stdout);
	}
	return joined;
}

if (import.meta.main) {
	const [folder = join(import.meta.dirname, '../../packages/engine/src/generated'), first, count] =
		process.argv.slice(2);
	if (first !== undefined) await checkRun(folder, Number(first), Number(count));
	else {
		const joined = checkAll(folder);
		if (joined === 0)
			throw new Error(
				'no built shader has the functions that the code on first use joins at, so no scene would ever draw it',
			);
		console.log(`The code on first use fits all ${joined} shaders that take some.`);
	}
}
