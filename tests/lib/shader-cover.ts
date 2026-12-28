// The shader programs that stand for every one in a browser that cannot compile them all in CI's
// time: the choice of `coverOf` (tests/pages/lib/shader-list.ts) over the names that the generated
// modules hold, and the parts of the shaders page that compile it. The page cannot make the choice:
// it knows a module's builds only once it has downloaded the module, and all of them are 2.5 GB,
// which stalls Safari on CI's Macs (D-189). So the runner chooses, writes the parts to a file under
// target/, and the dev server gives each page its own (tests/lib/report-collector.ts).
//   bun --conditions=null3d-source tests/lib/shader-cover.ts    writes the parts and says how many
//                                    programs they hold, for a page opened by hand
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as gpu from '../../packages/engine/src/generated/gpu.ts';
import { withImports } from '../../tools/lib/script-imports.ts';
import {
	type CoverModule,
	type CoverParts,
	coverModules,
	coverOf,
	coverPartsOf,
} from '../pages/lib/shader-list.ts';
import { SHADER_COVER_FILE } from './report-collector.ts';
import { glslProgramNamesByModule, MAIN_MODULE, MODULE_DIR } from './shader-programs.ts';

/** What the generated constants call a permutation bit, before its name. */
const PERMUTATION = 'PERMUTATION_';

/** Every permutation bit's name, as the builds' names write it. */
export const PERMUTATION_BITS: readonly string[] = Object.keys(gpu)
	.filter((name) => name.startsWith(PERMUTATION))
	.map((name) => name.slice(PERMUTATION.length).toLowerCase());

/**
 * The programs that one part of the cover compiles, about 28 s of Safari on CI's Macs at 0.28 s each.
 * Small parts share the cover's compiles and downloads between the shards.
 */
const COVER_PROGRAMS_PER_PART = 100;

/** The cover's modules, chosen once: the generated modules do not change while a process runs. */
let modules: CoverModule[] | undefined;

/** The modules that hold the chosen programs, each with those that a page compiles from it. */
export function coverModuleList(): CoverModule[] {
	if (modules) return modules;
	const held = glslProgramNamesByModule();
	const every = [...held.values()].flat();
	modules = coverModules(coverOf(every, PERMUTATION_BITS), held);
	return modules;
}

/** The chosen programs of `list`, counted. */
const programsIn = (list: readonly CoverModule[]) =>
	list.reduce((sum, { programs }) => sum + programs.length, 0);

/** The cover's parts, shared out once: every plan that a test or the runner makes asks for them. */
let parts: CoverParts | undefined;

/** The parts of the shaders page that compile the cover. */
export function coverParts(): CoverParts {
	const list = coverModuleList();
	parts ??= coverPartsOf(list, Math.max(1, Math.ceil(programsIn(list) / COVER_PROGRAMS_PER_PART)));
	return parts;
}

/** The most programs that a part of the cover compiles. */
export const mostCoverPrograms = () => Math.max(...coverParts().map(programsIn));

/**
 * The bytes that one part of the cover downloads: the main module, which every part's page imports,
 * the part's own modules, and the tables of shared paragraphs that those import.
 */
export function coverPartBytes(part: readonly CoverModule[]): number {
	const files = withImports(
		MODULE_DIR,
		[MAIN_MODULE, ...part.map(({ file }) => file)],
		(file) => file === MAIN_MODULE,
	);
	return [...files].reduce((sum, file) => sum + statSync(join(MODULE_DIR, file)).size, 0);
}

/** Writes the cover's parts to the file that the dev server gives the shaders page its part from. */
export function writeShaderCover(): void {
	mkdirSync(dirname(SHADER_COVER_FILE), { recursive: true });
	writeFileSync(SHADER_COVER_FILE, `${JSON.stringify(coverParts())}\n`);
}

if (import.meta.main) {
	writeShaderCover();
	const parts = coverParts();
	const megabytes = parts.map((part) => Math.round(coverPartBytes(part) / 1e6));
	console.log(
		`${programsIn(coverModuleList())} programs in ${coverModuleList().length} modules and ${parts.length} parts of ${parts.map(programsIn).join(', ')} programs and ${megabytes.join(', ')} MB: ${SHADER_COVER_FILE}`,
	);
}
