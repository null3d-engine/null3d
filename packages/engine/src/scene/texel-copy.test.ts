// A texture's new texels copy into the core's memory through the memory's kept whole-memory views,
// which have no bound of their own. The copies must land at the texture's address after the memory
// grows, and data that is too long must throw and write nothing, in a development build and in a
// release build, which leaves the development checks out. The scenario runs in a Bun process of
// its own for each build, because the development constant is fixed when the engine's modules
// load.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { TexelCopyResult } from './texel-copy-scenario';

/** Runs the scenario with the development checks on or off, and returns what it found. */
function copiesIn(development: boolean): TexelCopyResult {
	const scenario = join(import.meta.dirname, 'texel-copy-scenario.ts');
	const code = `const { texelCopies } = await import(${JSON.stringify(scenario)});
console.log(JSON.stringify(texelCopies()));`;
	const run = Bun.spawnSync([
		process.execPath,
		'--define',
		`__NULL3D_DEV__=${development}`,
		'-e',
		code,
	]);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return JSON.parse(run.stdout.toString()) as TexelCopyResult;
}

/** What each build must leave: the copies in place past a growth, and too-long data refused. */
const EXPECTED: TexelCopyResult = {
	grown: {
		rgba8: { texels: Array(16).fill(3), before: [0, 0, 0, 0], moved: true },
		rgb8: { texels: [1, 2, 3, 255, 4, 5, 6, 255], before: [0, 0, 0, 0], moved: true },
		// Half floats of 1, then of -2.
		halves: { texels: Array(8).fill(0x3c00), before: [0, 0], moved: true },
		floats: { texels: Array(8).fill(0xc000), before: [0, 0], moved: true },
	},
	tooLong: { rgba8: 'E1208', halves: 'E1208', floats: 'E1208' },
	after: {
		rgba8: Array(16).fill(0xaa),
		halves: Array(8).fill(0xaa),
		floats: Array(8).fill(0xaa),
	},
};

describe('texel copies through the kept views', () => {
	test('land past a memory growth, and refuse data that is too long, in a development build', () => {
		expect(copiesIn(true)).toEqual(EXPECTED);
	});

	test('do the same in a release build, which keeps the count check', () => {
		expect(copiesIn(false)).toEqual(EXPECTED);
	});
});
