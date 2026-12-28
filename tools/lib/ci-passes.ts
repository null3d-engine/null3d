// The pass keys of the CI jobs whose parts pass again without building when an earlier run passed
// them with the same inputs: the Rust tests, the shader compiler's shards and the Vite plugin's
// compiler tests. CI's passes job runs this once, before those jobs. It works out each part's key
// from the hashes of the files that the part reads, which the job's own step gives in HASHES, and
// looks each key up in the Actions cache. A job whose every part passed then starts no runner at
// all, where a runner for each part to find its pass would take 30 of them in a run that changes no
// Rust or shader file. A job that runs reads its parts' keys from this job's answer, so each key
// has one source. Each key also ends with a hash of its job's definition, as the workflow file
// parses, so a change to a part's commands, tools or steps runs it again, and a YAML comment does
// not. The workflow's top-level settings are not in it.
//
// The shader compiler's shards are listed here, not in the workflow, because the run decides them
// ({@link shaderCompilerParts}): a pull request compares a sample of each entry's builds, and the
// scheduled run and a run started by hand compare every build.
//   bun tools/lib/ci-passes.ts    prints keys=, passed= and shader-compiler= lines, for $GITHUB_OUTPUT
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hashFiles, hashOf } from './build-cache';
import { ghAsync } from './gh';
import { wgslModules } from './wgsl-modules';

/** One part of a job's matrix, as the workflow lists it. */
export type MatrixEntry = Readonly<Record<string, string | number | undefined>>;

/** The hashes of the files that the parts read, by the names that the passes job's step gives. */
export type InputHashes = Readonly<Record<string, string>>;

/** The packing test, whose pass keys on the hash of the WGSL modules that it packs. */
const PACK = 'test:shader-compiler:pack';

/** How much of the shader build a shard of the shader compiler's job compares with the native one. */
export type Compare = 'sample' | 'full';

/** The events whose runs compare every build: the scheduled run, and a run started by hand. */
const FULL_EVENTS = ['schedule', 'workflow_dispatch'];

/**
 * The shards of each comparison. A full shard rebuilds its share of 93,000 builds through the shader
 * compiler. The largest of 20 took 589 s, so on a machine half as fast its job passes the limit of 20
 * minutes. The largest of 32 takes about 370 s. A shard of the sample rebuilds a bounded piece of each
 * of its entries, so most of its time reads the native build and checks its rules.
 */
const SHADER_COMPILER_SHARDS: Readonly<Record<Compare, number>> = { sample: 6, full: 32 };

/** What a run on `event` compares through the shader compiler. */
export const compareOf = (event: string | undefined): Compare =>
	FULL_EVENTS.includes(event ?? '') ? 'full' : 'sample';

/** The parts of the shader compiler's job, numbered from 1, whose shards count from 0. */
export function shaderCompilerParts(compare: Compare): MatrixEntry[] {
	const count = SHADER_COMPILER_SHARDS[compare];
	return Array.from({ length: count }, (_, i) => ({
		part: i + 1,
		shard: `${i}/${count}`,
		compare,
	}));
}

/** How a pass-keyed job names its parts and keys their passes. */
interface PassKeyed {
	/** The names of the hashes that its keys take, from the passes job's step. */
	readonly hashes: readonly string[];
	/** The name of a part, which the job's matrix also gives, to find its key in the answer. */
	part(entry: MatrixEntry): string;
	/** The part's key: its name and the hashes of the files that it reads. */
	key(entry: MatrixEntry, hashes: InputHashes, modules: string): string;
}

/** Every pass-keyed job of the workflow. */
export const PASS_KEYED: Readonly<Record<string, PassKeyed>> = {
	'rust-tests': {
		hashes: ['rust-shaders', 'rust-workspace'],
		part: (entry) => String(entry.id),
		key: (entry, hashes) =>
			`passed-v2-${entry.id}-${entry.shard ?? entry.partition}-${entry.shard ? hashes['rust-shaders'] : hashes['rust-workspace']}`,
	},
	'shader-compiler': {
		hashes: ['shader-compiler'],
		part: (entry) => String(entry.part),
		// A shard's sample is no pass of its whole share, so the key says which of the two it was.
		key: (entry, hashes) =>
			`passed-v5-shader-compiler-${entry.compare}-${entry.shard}-${hashes['shader-compiler']}`,
	},
	'shader-compiler-plugin': {
		hashes: ['plugin', 'plugin-tests'],
		part: (entry) => String(entry.script),
		key: (entry, hashes, modules) =>
			`passed-v2-shader-compiler-plugin-${entry.script}-${hashes.plugin}-${entry.script === PACK ? modules : hashes['plugin-tests']}`,
	},
};

/** A step of a job or of a composite action, as far as the pass keys read it. */
interface Step {
	readonly uses?: string;
}

/** A job of the workflow, as far as the pass keys read it. */
interface WorkflowJob {
	readonly strategy?: {
		readonly matrix?: { readonly include?: MatrixEntry[] | string; readonly shard?: number[] };
	};
	readonly steps?: readonly Step[];
}

/** The workflow's jobs, by name. */
export function workflowJobs(root: string): Readonly<Record<string, WorkflowJob>> {
	const workflow = Bun.YAML.parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
		jobs: Record<string, WorkflowJob>;
	};
	return workflow.jobs;
}

/**
 * The parts of each pass-keyed job, as the workflow lists them. A run that compares `compare` gives
 * the shader compiler's.
 */
export function workflowMatrices(
	root: string,
	compare: Compare,
	jobs: Readonly<Record<string, WorkflowJob>> = workflowJobs(root),
): Record<string, MatrixEntry[]> {
	return Object.fromEntries(
		Object.keys(PASS_KEYED).map((job) => {
			const listed = jobs[job]?.strategy?.matrix?.include;
			// The workflow takes these parts from this job's answer, as an expression.
			if (job === 'shader-compiler') return [job, shaderCompilerParts(compare)];
			return [job, Array.isArray(listed) ? listed : []];
		}),
	);
}

/** Hex digits of a job definition's hash that a key keeps: enough to tell definitions apart. */
const DEFINITION_DIGITS = 16;

/** The folders of the repository's own actions that `steps` use, such as `.github/actions/archive`. */
const localActions = (steps: readonly Step[] | undefined): string[] =>
	(steps ?? []).flatMap(({ uses }) => (uses?.startsWith('./') ? [uses.slice(2)] : []));

/** An action's own file in its folder, which the workflow's runner reads. */
const ACTION_FILE = 'action.yml';

/**
 * What every repository action that `job` uses holds, with the actions that those actions use in
 * turn: each action's definition as it parses, so its comments do not count, and the bytes of the
 * other files in its folder, such as a script that it runs.
 */
function actionContents(root: string, job: WorkflowJob | undefined): string[] {
	const actions = new Map<string, { runs?: { steps?: readonly Step[] } }>();
	const visit = (steps: readonly Step[] | undefined) => {
		for (const folder of localActions(steps)) {
			if (actions.has(folder)) continue;
			const action = Bun.YAML.parse(readFileSync(join(root, folder, ACTION_FILE), 'utf8')) as {
				runs?: { steps?: readonly Step[] };
			};
			actions.set(folder, action);
			visit(action.runs?.steps);
		}
	};
	visit(job?.steps);
	return [...actions.keys()].sort().flatMap((folder) => {
		const others = readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
			.filter((file) => file !== ACTION_FILE)
			.map((file) => join(folder, file))
			.filter((file) => statSync(join(root, file)).isFile())
			.sort();
		return [folder, JSON.stringify(actions.get(folder)), hashFiles(root, others)];
	});
}

/**
 * A hash of the definition of each job of `names`, by default every pass-keyed one: its steps,
 * commands, tools, settings and matrix, as the workflow file parses, so its comments and layout do
 * not count, and what the repository's own actions that it runs hold.
 */
export function jobDefinitions(
	root: string,
	jobs: Readonly<Record<string, WorkflowJob>> = workflowJobs(root),
	names: readonly string[] = Object.keys(PASS_KEYED),
): Record<string, string> {
	return Object.fromEntries(
		names.map((job) => [
			job,
			hashOf(JSON.stringify(jobs[job] ?? null), ...actionContents(root, jobs[job])).slice(
				0,
				DEFINITION_DIGITS,
			),
		]),
	);
}

/** The hash of the WGSL modules that the packing test compiles. */
export const modulesHash = (root: string): string => hashFiles(root, wgslModules(root));

/**
 * Each pass-keyed job's parts, by name, with their keys: the hashes of the files that each part
 * reads, then the hash of its job's definition.
 */
export function passKeys(
	matrices: Readonly<Record<string, readonly MatrixEntry[]>>,
	hashes: InputHashes,
	modules: string,
	definitions: Readonly<Record<string, string>>,
): Record<string, Record<string, string>> {
	return Object.fromEntries(
		Object.entries(PASS_KEYED).map(([job, keyed]) => {
			for (const name of keyed.hashes)
				if (hashes[name] === undefined) throw new Error(`no hash named ${name} for ${job}`);
			const definition = definitions[job];
			if (definition === undefined) throw new Error(`no definition of ${job}`);
			const entries = matrices[job] ?? [];
			if (entries.length === 0) throw new Error(`the workflow lists no parts of ${job}`);
			return [
				job,
				Object.fromEntries(
					entries.map((entry) => [
						keyed.part(entry),
						`${keyed.key(entry, hashes, modules)}-${definition}`,
					]),
				),
			];
		}),
	);
}

/** The refs, newest-run first, of each cache entry whose key is `key`. */
export type CacheRefs = (key: string) => Promise<string[]>;

/** Lists a key's cache entries through the REST API, which the passes job may read. */
export const cacheRefsOf =
	(repository: string, root: string): CacheRefs =>
	async (key) => {
		const out = await ghAsync(
			[
				'api',
				`repos/${repository}/actions/caches?key=${encodeURIComponent(key)}`,
				'--jq',
				'.actions_caches[] | [.key, .ref] | @tsv',
			],
			root,
		);
		// The API matches a key's prefix, so an entry of a longer key is no pass of this one.
		return out
			.split('\n')
			.map((line) => line.split('\t'))
			.filter(([found]) => found === key)
			.map(([, ref]) => ref ?? '');
	};

/**
 * The keys that a run on `refs` can restore, as the cache action would: an entry saved on one of
 * them. A lookup that fails counts as no pass, so its part runs and finds its own answer.
 */
export async function heldKeys(
	keys: readonly string[],
	refs: readonly string[],
	refsOf: CacheRefs,
): Promise<Set<string>> {
	const held = await Promise.all(
		keys.map(async (key) => {
			try {
				return (await refsOf(key)).some((ref) => refs.includes(ref)) ? key : undefined;
			} catch (e) {
				console.error(`could not look up ${key}, so its part runs: ${(e as Error).message}`);
				return undefined;
			}
		}),
	);
	return new Set(held.filter((key) => key !== undefined));
}

/** The jobs whose every part's key is held. */
export function passedJobs(
	keys: Readonly<Record<string, Readonly<Record<string, string>>>>,
	held: ReadonlySet<string>,
): string[] {
	return Object.entries(keys)
		.filter(([, parts]) => Object.values(parts).every((key) => held.has(key)))
		.map(([job]) => job);
}

if (import.meta.main) {
	const root = join(import.meta.dirname, '../..');
	const { GITHUB_REPOSITORY, GITHUB_REF, GITHUB_EVENT_NAME, DEFAULT_BRANCH, HASHES } = process.env;
	if (!GITHUB_REPOSITORY || !GITHUB_REF || !DEFAULT_BRANCH || !HASHES)
		throw new Error('set GITHUB_REPOSITORY, GITHUB_REF, DEFAULT_BRANCH and HASHES, as CI does');
	const jobs = workflowJobs(root);
	const compare = compareOf(GITHUB_EVENT_NAME);
	const matrices = workflowMatrices(root, compare, jobs);
	const definitions = jobDefinitions(root, jobs);
	const keys = passKeys(matrices, JSON.parse(HASHES), modulesHash(root), definitions);
	// A run restores the entries of its own ref and of the default branch.
	const refs = [GITHUB_REF, `refs/heads/${DEFAULT_BRANCH}`];
	const all = Object.values(keys).flatMap((parts) => Object.values(parts));
	const held = await heldKeys(all, refs, cacheRefsOf(GITHUB_REPOSITORY, root));
	const passed = passedJobs(keys, held);
	console.error(
		`${held.size} of ${all.length} parts passed before; whole jobs: ${passed.join(', ') || 'none'}`,
	);
	console.log(`keys=${JSON.stringify(keys)}`);
	console.log(`passed=${JSON.stringify(passed)}`);
	console.log(`shader-compiler=${JSON.stringify(shaderCompilerParts(compare))}`);
}
