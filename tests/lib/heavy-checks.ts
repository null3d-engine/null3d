// The checks that hold gigabytes, and the memory in MiB that each one's own process may hold. The
// unit run leaves these files out and `bun run test:heavy` runs them, so both read this one list
// ([Test memory](../../.dev/tests.md)).
//
// One list, because the two halves of it must agree: a file that the unit run leaves out and no
// runner names runs nowhere, and a file that a runner names without the unit run leaving it out
// runs twice.
export interface HeavyCheck {
	/** The test file, relative to the repository. */
	readonly file: string;
	/** Its measured peak in MiB, with room for a busier machine, which its process may hold. */
	readonly ceilingMiB: number;
	/**
	 * The environment that a check needs to run one part of its work. A check that reads more than
	 * one process may hold names one entry for each part, so that each part runs in a process of its
	 * own; a check without parts has none.
	 */
	readonly env?: Readonly<Record<string, string>>;
}

/**
 * The variable that names the part of a check's work that its process runs, as `part/parts`. A
 * check that runs in parts reads it, and its list names one entry for each part, so that the parts
 * together read every build ([Test memory](../../.dev/tests.md)).
 */
export const PART_ENV = 'NULL3D_CHECK_PART';

/** The checks. */
export const HEAVY_CHECKS: readonly HeavyCheck[] = [
	// The whole generated set beside the text the tests read their counts from. The set grows with
	// each feature that adds builds, and shares of it are held while the check runs: CI measured
	// 7,180 MiB against the older 7,168 figure, so the ceiling leaves room above the growth rather
	// than sitting twelve mebibytes under it.
	{ file: 'tests/lib/shader-set.test.ts', ceilingMiB: 8192 },
	// The engine's programs, read for every build the build wrote. The GLSL sources are most of the
	// generated set's bytes, and one process that reads every build of it holds 16,839 MiB on a
	// Mac, past what CI's runner holds beside the rest of the job. So the check runs in four parts,
	// each in a process of its own: a part reads every fourth build of the set, and the parts together
	// read them all. A part holds about 6,000 MiB, and each takes the 7,680 ceiling the whole check
	// had, with room for a busy machine.
	{
		file: 'packages/engine/src/gpu/webgl2/programs.test.ts',
		ceilingMiB: 7680,
		env: { [PART_ENV]: '1/4' },
	},
	{
		file: 'packages/engine/src/gpu/webgl2/programs.test.ts',
		ceilingMiB: 7680,
		env: { [PART_ENV]: '2/4' },
	},
	{
		file: 'packages/engine/src/gpu/webgl2/programs.test.ts',
		ceilingMiB: 7680,
		env: { [PART_ENV]: '3/4' },
	},
	{
		file: 'packages/engine/src/gpu/webgl2/programs.test.ts',
		ceilingMiB: 7680,
		env: { [PART_ENV]: '4/4' },
	},
	// The WebGPU pipeline layouts, read for every build the build wrote. A layout comes from the
	// WGSL side of a build alone, so this check reads the modules of the WGSL target and leaves the
	// WebGL2 ones alone: 1,599 MiB measured, against 10,251 for every module of both targets. It
	// keeps the 7,680 ceiling that the checks beside it take.
	{ file: 'packages/engine/src/gpu/webgpu/pipelines.test.ts', ceilingMiB: 7680 },
	// One bundle of the engine for each tree-shaking check, each in a process of its own, with an
	// empty module in place of the shader modules: about 1.5 GB each.
	{ file: 'packages/engine/src/math/tree-shaking-vec3.test.ts', ceilingMiB: 3072 },
	{ file: 'packages/engine/src/math/tree-shaking-quat.test.ts', ceilingMiB: 3072 },
	// One release build for each check, each in a process of its own.
	{ file: 'packages/engine/src/debug/release-runner.test.ts', ceilingMiB: 4096 },
	{ file: 'packages/engine/src/debug/release-draw-release.test.ts', ceilingMiB: 12288 },
	{ file: 'packages/engine/src/debug/release-draw-development.test.ts', ceilingMiB: 12288 },
	// A compressed block of index lists past one array's limit, decoded and read list by list: the
	// block and each list's copy, 540 MiB of arrays. 625 MiB measured on a Mac, and the ceiling
	// leaves room for a busier machine.
	{ file: 'packages/engine/src/scene/gltf-meshopt-block.test.ts', ceilingMiB: 1024 },
	// A 4096-pixel texture in ETC1S and UASTC. The encoder holds the source image, its mip chain
	// and the encoder's work, about a gigabyte measured on a Mac, so the ceiling leaves room for
	// a busier machine.
	{ file: 'packages/cli/src/assets/encoder-large.test.ts', ceilingMiB: 3072 },
	// A page of the add-on check's fixture, built with the source maps that the allocation gate reads.
	// The build links the engine's compiled shader files from the shared shader build instead of
	// bundling copies of them, so it holds the page's own code and the maps alone. When this figure
	// was set a Mac read 720 to 818 MiB and CI Linux about a quarter higher, near 1,020, and the
	// ceiling added about a tenth above that. The build has grown since. A Mac reads 1,370 MiB on the
	// baked-light diagnostics branch and 1,421 MiB on main's own tree, and CI Linux read 1,357 MiB and
	// then 1,654 MiB on the same build, so the figure moves with the runner as well as the tree. The
	// fixture imports the engine alone, so no add-on reaches this build and the growth has no named
	// cause. The bound holds the larger CI figure with about a quarter above it, which is a bound on
	// further growth rather than a figure that a re-run passes.
	{ file: 'packages/cli/src/add-on-page-build.test.ts', ceilingMiB: 2048 },
];

/**
 * The pattern that `bun test --path-ignore-patterns` takes to leave one check's file out of a run.
 * The whole path is named, so a file of the same name elsewhere is not left out with it.
 */
export const ignorePatternOf = (file: string) => `**/${file}`;
