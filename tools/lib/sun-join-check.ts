// Checks that the soft edges of the sun's shadow fit every built shader that reads that shadow. The
// engine joins them as text on the page, by the names of the functions there
// (`packages/engine/src/gpu/sun-joiner.ts`), so an edit of the shadow library that no longer fits
// must stop the shader build, not leave a page with hard edges. The shader build runs this file
// after it writes the modules, and a unit test runs the same check.
//   bun tools/lib/sun-join-check.ts [folder of the modules]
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

/** The names of the modules in `folder` that hold builds, without those of the soft edges. */
export function builtModules(folder: string): string[] {
	return readdirSync(folder)
		.filter((name) => MODULE.test(name) && !name.endsWith('.d.ts') && !JOIN_MODULE.test(name))
		.sort();
}

/** The joiners of the soft edges that the modules in `folder` hold. */
export async function joinersOf(folder: string): Promise<{ wgsl: SunJoiner; glsl: SunJoiner }> {
	const of = async (target: 'wgsl' | 'glsl') => {
		const file = join(folder, `shaders-sun-join-${target}.ts`);
		if (!existsSync(file)) throw new Error(`the shader build wrote no ${file}`);
		const { SHADERS } = (await import(file)) as { SHADERS: { sun_join: ShaderVariants } };
		return sunJoiner(target, SHADERS.sun_join);
	};
	return { wgsl: await of('wgsl'), glsl: await of('glsl') };
}

/** Joins the soft edges into each shader below `value` that reads the sun's shadow. */
function joinBelow(
	value: unknown,
	path: string,
	joiners: { wgsl: SunJoiner; glsl: SunJoiner },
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
	const own = OWN_NAME.exec(source);
	if (own) faults.push(`${path} ships ${own[0]}, which only the soft edges may hold`);
	if (!READS_SUN.test(source)) return 0;
	try {
		if (textures) joiners.glsl.joinStage(value as GlslStage);
		else joiners.wgsl.join(source);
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
	joiners: { wgsl: SunJoiner; glsl: SunJoiner },
): Promise<number> {
	const faults: string[] = [];
	const joined = joinBelow(await import(join(folder, name)), name, joiners, faults);
	if (faults.length > 0)
		throw new Error(
			`${faults.length} built shaders cannot take the soft edges of the sun's shadow. The join finds functions of lib/shadows.wgsl by name, so a renamed or changed function there must keep its SUN_JOIN form in step with the plain one:\n${faults.slice(0, 5).join('\n')}`,
		);
	return joined;
}

if (import.meta.main) {
	const folder =
		process.argv[2] ?? join(import.meta.dirname, '../../packages/engine/src/generated');
	const joiners = await joinersOf(folder);
	let joined = 0;
	for (const name of builtModules(folder)) joined += await checkSunJoin(folder, name, joiners);
	if (joined === 0)
		throw new Error(
			"no built shader reads the sun's shadow by the name that the soft edges join at, so no scene would ever draw them",
		);
	console.log(`The soft sun edges fit all ${joined} shaders that read the sun's shadow.`);
}
