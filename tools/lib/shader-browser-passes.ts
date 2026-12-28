// The pass keys of CI's shader-browser job, whose shards compile every generated shader in Chrome.
// A shard passes again without opening a browser when an earlier run passed it with the same
// shaders and the same test. Its key names the bytes of the generated modules, not the sources: only
// about one change in three to the shader crate's files changes a module. Those bytes are known only
// once the modules are built, so the build job runs this after its build, where the passes job, which
// runs before it, works out every other key (tools/lib/ci-passes.ts).
//
// Besides the modules, a key holds what the shards read: the shaders page, the spec, the Playwright
// config with the reporter that splits the tests, each with every file that it imports, the times
// that decide the split, the versions of Playwright, whose Chrome compiles the shaders, and of Vite,
// which serves the page, the dev server's step that rewrites the generated modules, the pattern that
// picks the tests, and the job's definition. It leaves out the rest of the dev server's config, which
// changes no shader and which every other browser job runs on. The key of `checked` stands for the browser-shards job's check that the shards ran every part between them, so
// the whole job starts no runner only when every shard and that check passed.
//   bun tools/lib/shader-browser-passes.ts    prints shader-browser-keys= and shader-browser-passed=
//                                             lines, for $GITHUB_OUTPUT
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashFiles, hashOf } from './build-cache';
import { cacheRefsOf, heldKeys, jobDefinitions, workflowJobs } from './ci-passes';
import { withImports } from './script-imports';
import { RECORD } from './shader-modules';

/** The job whose shards the keys name. */
export const SHADER_JOB = 'shader-browser';
/** The key that the check of the shards' split saves, beside the shards' own numbers. */
export const CHECKED = 'checked';

/** The files that the shards load first. Each brings every file that it imports. */
const ENTRIES = [
	'tests/pages/shaders.html',
	'tests/pages/shaders.ts',
	'tests/image/shaders.spec.ts',
	'tests/playwright.config.ts',
	'tests/lib/time-shards-reporter.ts',
	'tools/lib/generated-modules.ts',
];
/** The times that decide which shard runs which part, which the reporter reads by its path. */
const TIMES = 'tests/shard-times.json';
/** The packages whose versions change what the shards see, as `tests/package.json` or the root names them. */
const PACKAGES = ['@playwright/test', 'vite'];
/** The generated shader modules, whose record holds one hash of them all. */
const SHADER_MODULE = /\/generated\/shader/;

/** The files that the shards read outside the generated shader modules, sorted. */
export function shaderJobFiles(root: string): string[] {
	const read = withImports(root, ENTRIES, (file) => SHADER_MODULE.test(file));
	return [...read, TIMES].filter((file) => !SHADER_MODULE.test(file)).sort();
}

/** The versions of `PACKAGES` that the repository asks for. */
function packageVersions(root: string): string {
	const wanted = ['package.json', 'tests/package.json'].map((file) => {
		const { dependencies, devDependencies } = JSON.parse(readFileSync(join(root, file), 'utf8'));
		return { ...dependencies, ...devDependencies } as Record<string, string>;
	});
	return PACKAGES.map((name) => {
		const version = wanted.find((versions) => versions[name])?.[name];
		if (!version) throw new Error(`neither package.json nor tests/package.json names ${name}`);
		return `${name}@${version}`;
	}).join(' ');
}

/** The key of each shard of the job, by its number, and of the check of their split. */
export function shaderJobKeys(root: string, modules: string): Record<string, string> {
	const jobs = workflowJobs(root);
	const shards = jobs[SHADER_JOB]?.strategy?.matrix?.shard ?? [];
	if (shards.length === 0) throw new Error(`the workflow lists no shards of ${SHADER_JOB}`);
	const { env } = Bun.YAML.parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
		env?: Record<string, string>;
	};
	if (!env?.SHADER_TESTS) throw new Error('the workflow names no SHADER_TESTS');
	const inputs = hashOf(
		modules,
		hashFiles(root, shaderJobFiles(root)),
		packageVersions(root),
		env.SHADER_TESTS,
		jobDefinitions(root, jobs, [SHADER_JOB])[SHADER_JOB] as string,
	);
	return Object.fromEntries(
		[...shards, CHECKED].map((part) => [String(part), `passed-v1-${SHADER_JOB}-${part}-${inputs}`]),
	);
}

if (import.meta.main) {
	const root = join(import.meta.dirname, '../..');
	const { GITHUB_REPOSITORY, GITHUB_REF, DEFAULT_BRANCH } = process.env;
	if (!GITHUB_REPOSITORY || !GITHUB_REF || !DEFAULT_BRANCH)
		throw new Error('set GITHUB_REPOSITORY, GITHUB_REF and DEFAULT_BRANCH, as CI does');
	const { modules } = JSON.parse(readFileSync(join(root, RECORD), 'utf8')) as { modules?: string };
	if (!modules) throw new Error(`${RECORD} holds no hash of the modules`);
	const keys = shaderJobKeys(root, modules);
	const all = Object.values(keys);
	// A run restores the entries of its own ref and of the default branch.
	const refs = [GITHUB_REF, `refs/heads/${DEFAULT_BRANCH}`];
	const held = await heldKeys(all, refs, cacheRefsOf(GITHUB_REPOSITORY, root));
	console.error(`${held.size} of ${all.length} parts of ${SHADER_JOB} passed before`);
	console.log(`shader-browser-keys=${JSON.stringify(keys)}`);
	console.log(`shader-browser-passed=${all.every((key) => held.has(key))}`);
}
