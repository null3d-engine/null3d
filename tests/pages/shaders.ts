// Compiles every variant of the generated shader modules in this browser. Each GLSL program must
// compile and link in WebGL2, and every uniform block and texture that the reflection names must
// be declared in its source. The ones that the driver removed, because the program never reads
// them, are listed apart. Each WGSL module must compile in WebGPU when the browser has it,
// with the device feature `shader-f16` for the modules at half precision where the adapter has it.
// Failures carry the browser's info logs. Programs that link at the second try after Safari's random
// Metal fault are listed apart. The result gives the time the GLSL programs took.
// With `?part=k&parts=n`, the page downloads and checks only part k of n of the shader builds, so
// that several pages can share the work. With `?set=`, it checks only one set of them, such as the
// builds without the coat and sheen bit, a sample of those with it, the builds of the features that
// load on first use, or a sample of those. With `?set=cover`, it checks the GLSL programs that stand
// for every one (`coverOf`), and downloads only the modules that hold them, by the list that the
// runner wrote (`bun --conditions=null3d-source tests/lib/shader-cover.ts` writes it by hand).
// The page imports no more of the engine than the shaders and a few lines beside them: CI passes
// this page again without running it until a file that it imports changes, or a shader does
// (tools/lib/shader-browser-passes.ts).
import {
	everyShader,
	SHADERS,
	type ShaderVariants,
} from '../../packages/engine/src/generated/shaders';
import { noteDownloads, progress, run } from './lib/result';
import { checkGlslPrograms, checkWgslModules, type ShaderFailure } from './lib/shader-checks';
import {
	COVER_SET,
	COVER_URL,
	type CoverModule,
	glslProgramsOf,
	inShaderSet,
	SHADER_SETS,
	type ShaderSet,
	wgslModulesOf,
} from './lib/shader-list';

const params = new URLSearchParams(location.search);
const part = Number(params.get('part') ?? 1);
const parts = Number(params.get('parts') ?? 1);
const set = (params.get('set') ?? 'all') as ShaderSet | typeof COVER_SET;

/** The folder of the generated modules, as the dev server serves it. */
const GENERATED = '/packages/engine/src/generated';
/** The generated module that this page imports itself. */
const MAIN_MODULE = 'shaders.ts';

type Shaders = Readonly<Record<string, ShaderVariants>>;

/** This part's programs of the cover, by name, from the modules that hold them and no other. */
async function coverPrograms() {
	const answer = await fetch(`${COVER_URL}?part=${part}&parts=${parts}`);
	if (!answer.ok)
		throw new Error(
			`the dev server has no part ${part} of ${parts} of the cover (${answer.status}); the runner writes the parts, and so does \`bun --conditions=null3d-source tests/lib/shader-cover.ts\``,
		);
	const modules = (await answer.json()) as CoverModule[];
	const programs = await Promise.all(
		modules.map(async ({ file, programs }) => {
			const shaders: Shaders =
				file === MAIN_MODULE
					? SHADERS
					: ((await import(/* @vite-ignore */ `${GENERATED}/${file}`)) as { SHADERS: Shaders })
							.SHADERS;
			const held = new Map(glslProgramsOf(shaders));
			return programs.map((name) => {
				const program = held.get(name);
				if (!program) throw new Error(`${file} holds no program ${name}, which the cover names`);
				return [name, program] as const;
			});
		}),
	);
	return programs.flat();
}

/** This part's share of every shader, kept to the programs and modules of `one`. */
async function programsOfSet(one: ShaderSet) {
	const inSet = ([name]: readonly [string, unknown]) => inShaderSet(name, one);
	const shaders = await everyShader(part, parts);
	return {
		glsl: glslProgramsOf(shaders).filter(inSet),
		wgsl: wgslModulesOf(shaders).filter(inSet),
	};
}

run('shaders', async () => {
	if (!Number.isInteger(part) || !Number.isInteger(parts) || part < 1 || part > parts)
		throw new Error(`no part ${params.get('part')} of ${params.get('parts')}`);
	if (set !== COVER_SET && !SHADER_SETS.includes(set))
		throw new Error(`no set of shaders named ${set}`);
	// This part's share of the shaders of the main module and of the device modules, kept to the
	// set that the page checks. The trail notes the download, which can outlast the compiles.
	progress(`downloading part ${part} of ${parts} of the shader modules`);
	const checked = await noteDownloads(
		set === COVER_SET ? coverPrograms().then((glsl) => ({ glsl, wgsl: [] })) : programsOfSet(set),
		'the shader modules',
	);
	progress('downloaded the shader modules');
	const failures: ShaderFailure[] = [];
	const glslStart = performance.now();
	const glsl = await checkGlslPrograms(checked.glsl, failures);
	const glslSeconds = Math.round(performance.now() - glslStart) / 1000;
	const wgsl = await checkWgslModules(checked.wgsl, failures);
	return {
		glslPrograms: glsl.programs,
		glslSeconds,
		multiDraw: glsl.multiDraw,
		parallelCompile: glsl.parallel,
		skipped: glsl.skipped,
		removed: glsl.removed,
		relinked: glsl.relinked,
		renderer: glsl.renderer,
		webgpu: wgsl.webgpu,
		wgslModules: wgsl.modules,
		wgslSkipped: wgsl.skipped,
		// What the part's share holds, so a part whose modules all need 16-bit floats reads as
		// checked on a GPU that has none rather than as one that drew nothing.
		wgslExpected: checked.wgsl.length,
		failures,
	};
});
