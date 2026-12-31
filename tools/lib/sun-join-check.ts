// Checks that the soft edges of the sun's shadow fit every built shader that reads that shadow. The
// engine joins them as text on the page, by the names of the functions there
// (`packages/engine/src/gpu/sun-joiner.ts`), so an edit of the shadow library that no longer fits
// must stop the shader build, not leave a page with hard edges. The build validates each shader
// before the join, and the joined text exists only on the page. So the check also looks for what a
// GPU would refuse there: a texture or a sampler that the soft edges read and nothing declares. The
// shader build runs this file after it writes the modules, and a unit test runs the same check on one
// small module of each kind and on the debug view of the shadows, which declares the fewest.
// An imported module stays in memory until its process ends, and the modules hold gigabytes, so the
// check reads them in runs of its own file, one after another, each with a small share of them.
//   bun tools/lib/sun-join-check.ts [folder of the modules] [first module] [count of modules]
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
	GlslStage,
	ShaderVariants,
	WgslShader,
} from '../../packages/engine/src/generated/shaders';
import { type SunJoiner, sunJoiner } from '../../packages/engine/src/gpu/sun-joiner';

/** The modules that hold the soft edges themselves. */
const JOIN_MODULE = /^shaders-sun-join-(wgsl|glsl)\.ts$/;
/** Every other module of builds. */
const MODULE = /^shaders-.*\.(ts|js)$/;
/** A read of the sun's shadow. */
const READS_SUN = /\bsun_shadow\w*\(/;
/** The start of the names that only the soft edges have. */
const OWN_NAME = /\b(?:sun_soft_|SunSoft|SUN_SOFT_)\w*/;
/**
 * The builds that ship them, which no join reaches: the volumetric fog's under clouds, and the lit
 * particles', whose vertex shader reads the clouds' shade.
 */
const OF_CLOUDS = /_cloud_fog\b|\bparticle_(?:strip_)?lit/;

/** The declaration of a texture, a sampler or a buffer in a built shader. */
const RESOURCE =
	/^(?:@group\(\d+\) @binding\(\d+\)\s+var(?:<[^>]+>)?|uniform highp \w+) (\w+)[:;]/gm;

/** What joins the soft edges into the shaders of both GPU paths, and what those edges read. */
export interface Joiners {
	readonly wgsl: SunJoiner;
	readonly glsl: SunJoiner;
	/** The names of the textures, samplers and buffers that the file of the soft edges declares. */
	readonly resources: ReadonlySet<string>;
}

/** The textures, samplers and buffers that `source` declares. */
function resourcesOf(source: string): string[] {
	return [...source.matchAll(RESOURCE)].map(([, name]) => name as string);
}

/** The names of `resources` that `source` reads and does not declare, which no GPU takes. */
function undeclaredIn(source: string, resources: ReadonlySet<string>): string[] {
	const declared = new Set(resourcesOf(source));
	return [...resources].filter(
		(name) => !declared.has(name) && new RegExp(`\\b${name}\\b`).test(source),
	);
}

/** The names of the modules in `folder` that hold builds, without those of the soft edges. */
export function builtModules(folder: string): string[] {
	return readdirSync(folder)
		.filter((name) => MODULE.test(name) && !name.endsWith('.d.ts') && !JOIN_MODULE.test(name))
		.sort();
}

/** The joiners of the soft edges that the modules in `folder` hold. */
export async function joinersOf(folder: string): Promise<Joiners> {
	const resources = new Set<string>();
	const of = async (target: 'wgsl' | 'glsl') => {
		const file = join(folder, `shaders-sun-join-${target}.ts`);
		if (!existsSync(file)) throw new Error(`the shader build wrote no ${file}`);
		const { SHADERS } = (await import(file)) as { SHADERS: { sun_join: ShaderVariants } };
		for (const { wgsl, glsl } of Object.values(SHADERS.sun_join))
			for (const source of [wgsl?.source, glsl?.main?.fragment.source])
				for (const name of resourcesOf(source ?? '')) resources.add(name);
		return sunJoiner(target, SHADERS.sun_join);
	};
	return { wgsl: await of('wgsl'), glsl: await of('glsl'), resources };
}

/** Joins the soft edges into each shader below `value` that reads the sun's shadow. */
function joinBelow(value: unknown, path: string, joiners: Joiners, faults: string[]): number {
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
	if (!READS_SUN.test(source)) return 0;
	try {
		const stage = textures && joiners.glsl.joinStage(value as GlslStage);
		const joined = stage ? stage.source : joiners.wgsl.join(source);
		const missing = undeclaredIn(joined, joiners.resources);
		if (missing.length > 0)
			throw new Error(`with the soft edges it reads ${missing}, which it does not declare`);
		const bound = new Set(stage?.textures.map(({ name }) => name));
		const unbound = stage && resourcesOf(joined).find((name) => !bound.has(name));
		if (unbound)
			throw new Error(
				`with the soft edges it reads ${unbound}, which has no place in a bind group`,
			);
	} catch (error) {
		faults.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return 1;
}

/**
 * Checks the builds of the module `name` in `folder`, and returns how many of them read the sun's
 * shadow. It throws when the soft edges do not fit one of them.
 */
export async function checkSunJoin(
	folder: string,
	name: string,
	joiners: Joiners,
): Promise<number> {
	const faults: string[] = [];
	const joined = joinBelow(await import(join(folder, name)), name, joiners, faults);
	if (faults.length > 0)
		throw new Error(
			`${faults.length} built shaders cannot take the soft edges of the sun's shadow. The join finds functions of lib/shadows.wgsl by name, so a renamed or changed function there must keep its SUN_JOIN form in step with the plain one:\n${faults.slice(0, 5).join('\n')}`,
		);
	return joined;
}

/** The modules that one run reads, which bounds its memory. */
const MODULES_PER_RUN = 250;

/** Checks `count` modules of `folder` from the one at `first`, and prints how many builds read the sun. */
async function checkRun(folder: string, first: number, count: number): Promise<void> {
	const joiners = await joinersOf(folder);
	let joined = 0;
	for (const name of builtModules(folder).slice(first, first + count))
		joined += await checkSunJoin(folder, name, joiners);
	console.log(joined);
}

/** Checks every module of `folder` in runs of their own, and returns how many builds read the sun. */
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
				"no built shader reads the sun's shadow by the name that the soft edges join at, so no scene would ever draw them",
			);
		console.log(`The soft sun edges fit all ${joined} shaders that read the sun's shadow.`);
	}
}
