// Checks the CI workflow's job graph, its shard lists and the reuse of its work. A typo in the
// graph or the lists breaks CI without failing any job: a job missing from ci-passed's needs never
// gates a pull request, a job that skips where ci-passed does not expect it fails every run that
// skips it, and a shard missing from a matrix never runs its tests. A fault in the reuse costs time on every
// run, or reuses a pass that no longer holds, and fails nothing: a job that builds what the build
// job made, a test of the whole shader set in two jobs, and a pass key that misses a script that
// its part starts ([Efficient jobs](../../.dev/pull-requests.md#efficient-jobs)).
import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { BENCH_SCENES, JOBS_PAGES } from '../../bench/lib/parity.ts';
import { PARTS as FRESH_PROJECT_PARTS, PACKED } from '../../tests/fresh-project.ts';
import { PRODUCTION_BUILD_PAGES, PRODUCTION_BUILD_TESTS } from '../../tests/lib/server.ts';
import { SHARD_RECORDS_DIR, TIME_SHARDS_ENV } from '../../tests/lib/time-shards-reporter.ts';
import { HEARTBEAT_SECONDS } from '../../tests/pages/lib/runner-rules.ts';
import { CDN_BUILD_SWITCH } from './cdn.ts';
import { type Compare, compareOf, PASS_KEYED, shaderCompilerParts } from './ci-passes.ts';
import { withImports } from './script-imports.ts';
import { CHECKED, SHADER_JOB } from './shader-browser-passes.ts';
import { type ShardWorkflow, timeSplitJobs } from './shard-list.ts';
import { LIMIT_MINUTES } from './shard-times.ts';
import { TESTING_JOB, testerNamed, treeMarker } from './tested-tree.ts';

interface Step {
	id?: string;
	name?: string;
	run?: string;
	uses?: string;
	'continue-on-error'?: boolean;
	'timeout-minutes'?: number;
	if?: string;
	with?: Record<string, unknown>;
	env?: Record<string, string>;
}

interface Job {
	needs?: string | string[];
	outputs?: Record<string, string>;
	if?: string;
	env?: Record<string, string>;
	'timeout-minutes'?: number | string;
	strategy?: { matrix?: Record<string, unknown> & { include?: Record<string, unknown>[] } };
	steps?: Step[];
}

/** A hand-started run's input, as the workflow writes it. */
interface DispatchInput {
	type?: string;
	default?: unknown;
	description?: string;
}

const ROOT = join(import.meta.dirname, '../..');
const workflow = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
	on: {
		push?: { branches?: string[] };
		pull_request?: { branches?: string[]; types?: string[] };
		workflow_dispatch?: { inputs?: Record<string, DispatchInput> };
		schedule?: { cron: string }[];
	};
	concurrency: { group: string; 'cancel-in-progress': string };
	env?: Record<string, string>;
	jobs: Record<string, Job>;
};
const jobs = workflow.jobs;
/**
 * The shader compiler's matrix as the workflow writes it: an expression, whose parts the passes job
 * lists. The checks below read the parts of a pull request's run in its place.
 */
const COMPILER_MATRIX: unknown = jobs['shader-compiler']?.strategy?.matrix?.include;
if (jobs['shader-compiler']?.strategy?.matrix)
	jobs['shader-compiler'].strategy.matrix.include = shaderCompilerParts('sample');
const scripts = (
	JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
		scripts: Record<string, string>;
	}
).scripts;

/** A value as the workflow writes it: an expression that GitHub works out when the run starts. */
const expression = (text: string) => `\${{ ${text} }}`;
const needsOf = (job: Job | undefined): string[] =>
	job?.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs];
const oneTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const jobNamed = (name: string): Job => {
	const job = jobs[name];
	if (!job) throw new Error(`the workflow has no job ${name}`);
	return job;
};
const matrixOf = (name: string) => jobNamed(name).strategy?.matrix ?? {};

/** A command with each `bun run <script>` of package.json written out as the script's commands. */
function expanded(command: string, seen: ReadonlySet<string> = new Set()): string {
	return command.replace(/\bbun run ([\w:-]+)/g, (call, name: string) => {
		const script = scripts[name];
		return script === undefined || seen.has(name)
			? call
			: expanded(script, new Set([...seen, name]));
	});
}

/** The matrix's combinations: its include entries, or else each value of its one list. */
function combinations(job: Job): Record<string, unknown>[] {
	const { include, ...lists } = job.strategy?.matrix ?? {};
	if (include) return include;
	const [key, values] = Object.entries(lists)[0] ?? [];
	return Array.isArray(values) && key ? values.map((value) => ({ [key]: value })) : [{}];
}

/** One command that a job runs, for one combination of its matrix, with the environment it sees. */
interface Command {
	text: string;
	env: Record<string, string>;
	entry: Record<string, unknown>;
}

/**
 * Every command that a job runs, for each combination of its matrix, with the matrix's values in
 * place and package.json's scripts written out.
 */
function commandsOf(job: Job): Command[] {
	return combinations(job).flatMap((entry) =>
		(job.steps ?? []).flatMap(({ run, env }) => {
			if (run === undefined) return [];
			const text = run.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key: string) =>
				String(entry[key] ?? ''),
			);
			return [{ text: expanded(text), env: { ...job.env, ...env }, entry }];
		}),
	);
}

/** True when `step` is a step of the cache action that does `kind`, at any version. */
const isCacheStep = (step: Step, kind: 'save' | 'restore') =>
	step.uses?.startsWith(`actions/cache/${kind}@`) === true;

/** The parts of an expression between each `separator` outside parentheses and quoted text. */
function topLevel(text: string, separator: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quoted = false;
	let start = 0;
	for (let at = 0; at < text.length; at++) {
		const char = text[at];
		if (char === "'") quoted = !quoted;
		else if (quoted) continue;
		else if (char === '(') depth++;
		else if (char === ')') depth--;
		else if (depth === 0 && text.startsWith(separator, at)) {
			parts.push(text.slice(start, at));
			start = at + separator.length;
			at += separator.length - 1;
		}
	}
	parts.push(text.slice(start));
	return parts.map((part) => part.trim());
}

/** True when the parentheses at the start and the end of `text` hold all of it. */
function enclosed(text: string): boolean {
	if (!text.startsWith('(') || !text.endsWith(')')) return false;
	let depth = 0;
	let quoted = false;
	for (const char of text.slice(0, -1)) {
		if (char === "'") quoted = !quoted;
		else if (quoted) continue;
		else if (char === '(') depth++;
		else if (char === ')' && --depth === 0) return false;
	}
	return true;
}

/**
 * True when a step's `condition` holds only where the restore step `id` found no cache under its
 * key: the rule is a term of the `&&` of each branch of an `||`.
 */
function skipsOnHit(condition: string, id: string): boolean {
	let text = condition
		.trim()
		.replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
		.trim();
	while (enclosed(text)) text = text.slice(1, -1).trim();
	const branches = topLevel(text, '||');
	if (branches.length > 1) return branches.every((branch) => skipsOnHit(branch, id));
	const terms = topLevel(text, '&&');
	if (terms.length > 1) return terms.some((term) => skipsOnHit(term, id));
	return new RegExp(`^steps\\.${id}\\.outputs\\.cache-hit\\s*!=\\s*'true'$`).test(text);
}

/**
 * The key of a cache step of `job`, in one form for each way that the workflow can write it: an
 * expression with or without spaces, a `format()` call, a variable of the step, the job or the
 * workflow's `env`, and the key that a restore step of the job gives as its `cache-primary-key`
 * output.
 */
function keyOf(
	step: Step,
	job: Job,
	env: Record<string, string>,
	seen: ReadonlySet<Step> = new Set(),
): string {
	const variables: Record<string, string> = { ...env, ...job.env, ...step.env };
	const resolve = (text: string, expanding: ReadonlySet<string>): string =>
		text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, inner: string) => {
			const name = /^env\.(\w+)$/.exec(inner)?.[1];
			if (name !== undefined && name in variables && !expanding.has(name))
				return resolve(String(variables[name]), new Set([...expanding, name]));
			const id = /^steps\.([\w-]+)\.outputs\.cache-primary-key$/.exec(inner)?.[1];
			const restore = (job.steps ?? []).find(
				(other) => id !== undefined && other.id === id && isCacheStep(other, 'restore'),
			);
			if (restore && !seen.has(restore)) return keyOf(restore, job, env, new Set([...seen, step]));
			const call = /^format\(\s*'((?:[^']|'')*)'\s*(?:,([\s\S]*))?\)$/.exec(inner);
			if (!call) return expression(inner);
			const values = (call[2] === undefined ? [] : topLevel(call[2], ',')).map((value) => {
				const text = /^'((?:[^']|'')*)'$/.exec(value)?.[1];
				return text?.replaceAll("''", "'") ?? resolve(expression(value), expanding);
			});
			return (call[1] ?? '')
				.replaceAll("''", "'")
				.replace(/\{\{|\}\}|\{(\d+)\}/g, (part, index?: string) =>
					index === undefined ? (part[0] ?? '') : (values[Number(index)] ?? part),
				);
		});
	return resolve(String(step.with?.key ?? ''), new Set());
}

/**
 * Each save of a cache under a key that a restore of its job may have found, without the rule that
 * skips the save when the restore found the key. A key keeps its first save. A second save of the
 * same key packs the files and then finds the key taken, which costs the time of the pack and saves
 * nothing. A key of the run's own attempt is new in each run, so no restore finds it. An expression
 * that gives no text on one branch of its `||` may leave its part out of the key.
 */
function unguardedSaves(
	workflowJobs: Record<string, Job>,
	env: Record<string, string> = {},
): string[] {
	const optional = /\$\{\{(?:(?!\}\}).)*\|\|\s*''\s*\}\}/g;
	return Object.entries(workflowJobs).flatMap(([name, job]) => {
		const steps = job.steps ?? [];
		return steps
			.filter((save) => isCacheStep(save, 'save'))
			.flatMap((save) => {
				const key = keyOf(save, job, env);
				const forms = [key, key.replace(optional, '')];
				if (forms.every((form) => form.includes('github.run_attempt'))) return [];
				return steps
					.filter(
						(restore) =>
							isCacheStep(restore, 'restore') &&
							forms.includes(keyOf(restore, job, env)) &&
							!skipsOnHit(save.if ?? '', restore.id ?? ''),
					)
					.map((restore) => `${name}: ${save.name ?? key} after ${restore.id}`);
			});
	});
}

/** The shared actions that run steps of their own, each as a job of its steps, by file. */
function sharedActions(files: Record<string, string>): Record<string, Job> {
	return Object.fromEntries(
		Object.entries(files).flatMap(([file, text]) => {
			const { runs } = Bun.YAML.parse(text) as { runs?: { using?: string; steps?: Step[] } };
			return runs?.using === 'composite' ? [[file, { steps: runs.steps }]] : [];
		}),
	);
}

/** The browser jobs whose shards split their tests by time, and the job that checks their split. */
const TIME_SPLIT_JOBS = timeSplitJobs(workflow as ShardWorkflow).map(({ name }) => name);
const SHARD_CHECK = 'browser-shards';

/** The job that counts the shards of the jobs that split by time. */
const SHARD_PLAN = 'shard-plan';

/** The minutes that a workflow file writes for a limit: a number, or a matrix value of a job. */
function limitOf(value: number | string | undefined, entry: Record<string, unknown>): number {
	const key = /^\$\{\{\s*matrix\.(\w+)\s*\}\}$/.exec(String(value))?.[1];
	const read = key === undefined ? value : entry[key];
	// An expression that picks one of several limits may pick the longest.
	return typeof read === 'string' && read.startsWith('${{')
		? Math.max(...[...read.matchAll(/(?<![\w.'])\d+(?![\w.'])/g)].map(([number]) => Number(number)))
		: Number(read);
}

/** What breaks the rule that no job may take longer than `LIMIT_MINUTES`, by job. */
function overLimit(workflowJobs: Record<string, Job>): string[] {
	const fits = (minutes: number) => minutes > 0 && minutes <= LIMIT_MINUTES;
	return Object.entries(workflowJobs).flatMap(([name, job]) =>
		combinations(job).flatMap((entry) => {
			const own = limitOf(job['timeout-minutes'], entry);
			const steps = (job.steps ?? []).filter(
				(step) =>
					step['timeout-minutes'] !== undefined && !fits(limitOf(step['timeout-minutes'], entry)),
			);
			return [
				...(fits(own) ? [] : [`${name}: ${job['timeout-minutes'] ?? 'no limit'}`]),
				...steps.map((step) => `${name}, ${step.name ?? step.uses}: ${step['timeout-minutes']}`),
			];
		}),
	);
}

/** The jobs that start the heavy work, which a documentation-only pull request skips (D-413). */
const DOCS_SKIP_ROOTS = [
	'rust-lint',
	'passes',
	'shader-entries',
	'browser-caches',
	'size-base',
	'fuzz',
];

/** The condition of a job that skips on main when a pull request's run tested the same tree. */
const UNTESTED = "needs.changes.outputs.tested != 'true'";

/**
 * The jobs that run on main also when a pull request's run tested its tree (D-523): those that save
 * a cache which pull requests restore, and those that such a job needs. A pull request restores
 * main's caches and its own, never another pull request's. Every other job must skip, so a new job
 * goes in this list only when it saves a cache or feeds a job that does.
 */
const KEPT_ON_TESTED_MAIN = new Set([
	'passes',
	'shader-entries',
	'browser-caches',
	'rust-lint',
	'rust-tests',
	'build',
	'sketch-shaders',
	'size-base',
	'size-parts',
	'wasm-checks',
	'shader-compiler',
	'shader-compiler-plugin',
	SHADER_JOB,
	'load-pages',
]);

/**
 * The jobs that skip on such a run although they save a cache, each with the reason why pull
 * requests lose nothing by it.
 */
const SKIPS_WITH_CACHE: Readonly<Record<string, string>> = {
	'docs-and-tools':
		"the type check's record saves 1.5 minutes beside unit tests that take longer than the check",
	'browser-shards': 'it runs, and saves its pass, on each run whose shader shards ran',
};

/** The archive action, which hands the build job's files and the load builds on (D-222). */
const ARCHIVE = './.github/actions/archive';

/** True when `job` moves the archive `name` through the archive action, in `mode`. */
const hands = (job: Job, name: string, mode: 'upload' | 'download') =>
	(job.steps ?? []).some(
		({ uses, with: given }) => uses === ARCHIVE && given?.name === name && given?.mode === mode,
	);

/** The jobs whose steps download the build job's files. */
const downloadsBuild = (job: Job) => hands(job, 'page-wasm', 'download');

/** Each job of each workflow with its steps: the file's name, the job's name and the steps. */
const workflowJobs = (): [file: string, name: string, steps: Step[]][] =>
	readdirSync(join(ROOT, '.github/workflows')).flatMap((file) => {
		const parsed = Bun.YAML.parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
			jobs: Record<string, Job>;
		};
		return Object.entries(parsed.jobs).map(([name, job]): [string, string, Step[]] => [
			file,
			name,
			job.steps ?? [],
		]);
	});

/** Every file below a folder of the repository, by its path from the root. */
function filesBelow(folder: string): string[] {
	return readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' })
		.map((file) => join(folder, file))
		.filter((file) => statSync(join(ROOT, file)).isFile());
}

/** The scripts that the shader crate's Rust tests start, which they name by their path. */
const RUST_STARTED_SCRIPTS = [
	...new Set(
		filesBelow('crates/null3d-shaders/tests')
			.filter((file) => file.endsWith('.rs'))
			.flatMap((file) => [...readFileSync(join(ROOT, file), 'utf8').matchAll(/tools\/[\w-]+\.ts/g)])
			.map(([path]) => path),
	),
];

/** A script path in a command: a file of the repository that Bun runs or tests. */
const SCRIPT_PATH = /(?:^|[\s(])(?:\.\/)?((?:tools|tests|packages|bench)\/[\w./-]+\.[cm]?[jt]s)\b/g;
/** A relative import or a dynamic import of a relative path. */
/** The build job writes this folder, and the key names its inputs instead of its files. */
const GENERATED = 'packages/engine/src/generated/';

/** The scripts and every repository file that they import, directly or through other files. */
const scriptsWithImports = (start: readonly string[]) =>
	withImports(ROOT, start, (file) => file.startsWith(GENERATED));

/**
 * The files and folders of the repository, by their paths from the root, that `file` names by a
 * path from its own folder, as `join(import.meta.dir, '../x')` or `import.meta.dirname` does. A
 * script that names the root that way reads files by their paths from the root too: each string in
 * it that is the path of a file of the repository counts, with each file beside it whose name
 * starts with that name and a dot, such as the declaration `x.wgsl.d.ts` that the plugin writes for
 * `x.wgsl`. A folder that such a script names is one that it walks, which its part keys on in its
 * own way. The root itself is no such path.
 */
function filesReadBeside(file: string): string[] {
	const text = readFileSync(join(ROOT, file), 'utf8');
	const beside = [...text.matchAll(/import\.meta\.dir(?:name)?\s*,\s*'([^']+)'/g)].map(
		([, path = '']) => relative(ROOT, resolve(ROOT, dirname(file), path)),
	);
	const fromRoot = beside.includes('')
		? [...text.matchAll(/'(\w[\w.-]*(?:\/[\w.-]+)+)'/g)].flatMap(([, path = '']) => {
				const folder = join(ROOT, dirname(path));
				if (!existsSync(join(ROOT, path)) || !statSync(join(ROOT, path)).isFile()) return [];
				const name = `${path.split('/').at(-1)}.`;
				const derived = readdirSync(folder)
					.filter((entry) => entry.startsWith(name))
					.map((entry) => join(dirname(path), entry));
				return [path, ...derived];
			})
		: [];
	return [...beside, ...fromRoot].filter(
		(path) => path !== '' && !path.startsWith('..') && existsSync(join(ROOT, path)),
	);
}

/** The globs of each hash that the passes job's step works out, by the hash's name. */
function passHashGlobs(): Map<string, string[]> {
	const step = jobNamed('passes').steps?.find(({ id }) => id === 'hashes');
	const globs = new Map<string, string[]>();
	for (const [, name = '', args = ''] of (step?.run ?? '').matchAll(
		/echo "([\w-]+)=\$\{\{ hashFiles\(([^)]*)\) \}\}"/g,
	))
		globs.set(
			name,
			[...args.matchAll(/'([^']+)'/g)].map(([, glob]) => glob ?? ''),
		);
	return globs;
}

/** A pattern of `hashFiles` as a regular expression over paths from the root. */
const globPattern = (glob: string) =>
	new RegExp(
		`^${glob
			.replace(/[.+^${}()|[\]\\]/g, '\\$&')
			.replace(/\*\*/g, '\0')
			.replace(/\*/g, '[^/]*')
			.replaceAll('\0', '.*')}$`,
	);

describe("CI's workflow", () => {
	it('gates main on every job through ci-passed', () => {
		const gated = needsOf(jobs['ci-passed']).sort();
		// The jobs that run after ci-passed act on its answer, so they cannot be among its needs.
		const others = Object.keys(jobs)
			.filter((name) => name !== 'ci-passed' && !needsOf(jobs[name]).includes('ci-passed'))
			.sort();
		expect(gated).toEqual(others);
	});

	it("runs a job after ci-passed on ci-passed's own result", () => {
		// GitHub's default condition needs every job before it to have passed, and a pass-keyed job
		// that passed in an earlier run is skipped, which would skip the job after ci-passed too.
		const after = Object.entries(jobs).filter(([, job]) => needsOf(job).includes('ci-passed'));
		expect(after.length).toBeGreaterThan(0);
		for (const [name, job] of after)
			expect(String(job.if), name).toStartWith(
				"${{ !cancelled() && needs.ci-passed.result == 'success' && ",
			);
	});

	it('lets only the commit check, a passed job, the docs-only path and a tested tree skip', () => {
		const step = jobNamed('ci-passed').steps?.find(({ name }) => name === 'Every job passed');
		// A merge into main squashes a pull request whose run checked each of its commits, so the
		// commit check runs only for a pull request and by hand, and ci-passed accepts its skip on
		// main's own runs alone.
		expect(jobNamed('commits').if).toBe(
			"github.event_name != 'push' && github.event_name != 'schedule' && !github.event.pull_request.draft",
		);
		expect(step?.env?.MAIN).toBe(
			expression("github.event_name == 'push' || github.event_name == 'schedule'"),
		);
		expect(step?.run).toContain('$main and .key == "commits"');
		// Only a push to main skips its test jobs for a tested tree, never the scheduled run.
		expect(step?.env?.TESTED).toBe(
			expression("github.event_name == 'push' && needs.changes.outputs.tested == 'true'"),
		);
		expect(step?.run).toContain('($tested and .key != "changes")');
		// A pass-keyed job skips when the passes job found every part passed, and ci-passed knows it.
		for (const name of Object.keys(PASS_KEYED)) {
			expect(jobNamed(name).if, name).toBe(
				expression(`!contains(fromJSON(needs.passes.outputs.passed), '${name}')`),
			);
			expect(needsOf(jobs[name]), name).toContain('passes');
		}
		expect(step?.env?.PASSED).toBe(expression("needs.passes.outputs.passed || '[]'"));
		expect(step?.run).toContain('(.key | IN($passed[]))');
		// The shader-browser job's keys are known once the shaders are built, so the build job answers.
		expect(jobNamed(SHADER_JOB).if).toBe(
			expression("needs.build.outputs.shader-browser-passed != 'true'"),
		);
		expect(step?.env?.SHADERS_PASSED).toBe(
			expression("needs.build.outputs.shader-browser-passed || 'false'"),
		);
		expect(step?.run).toContain('--argjson shaders "$SHADERS_PASSED"');
		expect(step?.run).toContain(`($shaders and .key == "${SHADER_JOB}")`);
		// A documentation-only pull request skips the heavy jobs, and ci-passed accepts each skip,
		// but not a skip of the job that decides whether the pull request is documentation-only.
		expect(step?.env?.DOCS_ONLY).toBe(expression("needs.changes.outputs.docs_only || 'false'"));
		expect(step?.run).toContain('($docs and .key != "changes")');
		// The docs-only check skips on every other run, and that skip is expected.
		expect(step?.run).toContain('.key == "docs-checks"');
		// Every other job that ci-passed waits for runs in every run, a pull request's run included.
		// The check of the browser shards' split runs after a shard's failure too, since a failing
		// shard still records its split.
		for (const name of needsOf(jobs['ci-passed']))
			if (name !== 'commits' && name !== SHADER_JOB && !(name in PASS_KEYED))
				expect(jobNamed(name).if, name).toBe(
					name === 'changes'
						? expression('!github.event.pull_request.draft')
						: name === SHARD_CHECK
							? expression(
									`!cancelled() && needs.changes.result == 'success' && needs.changes.outputs.docs_only != 'true' && (${UNTESTED} || needs.shader-browser.result == 'success')`,
								)
							: DOCS_SKIP_ROOTS.includes(name)
								? expression(
										`needs.changes.outputs.docs_only != 'true'${KEPT_ON_TESTED_MAIN.has(name) ? '' : ` && ${UNTESTED}`}`,
									)
								: name === 'docs-checks'
									? expression("needs.changes.outputs.docs_only == 'true'")
									: KEPT_ON_TESTED_MAIN.has(name)
										? undefined
										: expression(UNTESTED),
				);
	});

	it("skips on main each job that only tests, when a pull request's run tested the same tree", () => {
		const { outputs, steps = [] } = jobNamed('changes');
		// The lookup runs on a push alone, and any fault in it leaves the full run.
		const lookup = steps.find(({ id }) => id === 'tested');
		expect(lookup?.if).toBe("github.event_name == 'push'");
		expect(lookup?.['continue-on-error']).toBe(true);
		expect(lookup?.['timeout-minutes']).toBeLessThanOrEqual(3);
		expect(lookup?.run).toStartWith('bun tools/lib/tested-tree.ts --find "$TREE"');
		expect(outputs?.tested).toBe(expression("steps.tested.outputs.tested == 'true'"));
		expect(outputs?.tree).toBe(expression('steps.tree.outputs.tree'));
		// The marker names the tree that every job tests: the event's own commit, which is GitHub's
		// merge on a pull request. So the hash is HEAD's, and no job checks out another commit.
		const tree = steps.find(({ id }) => id === 'tree');
		expect(tree?.run).toBe(`echo "tree=$(git rev-parse 'HEAD^{tree}')" | tee -a "$GITHUB_OUTPUT"`);
		for (const name of ['changes', ...needsOf(jobs['ci-passed'])])
			for (const { uses, with: given } of jobNamed(name).steps ?? [])
				if (uses?.startsWith('actions/checkout@'))
					expect(given ?? {}, name).not.toHaveProperty('ref');
		// A job whose condition reads the changes job must need it, or GitHub reads nothing.
		const judged = needsOf(jobs['ci-passed']).filter(
			(name) => !['changes', 'commits', 'docs-checks'].includes(name),
		);
		for (const name of judged) {
			const skips = String(jobNamed(name).if ?? '').includes(UNTESTED);
			expect(skips, `${name}: skip it on a tested tree, or list it as kept`).toBe(
				!KEPT_ON_TESTED_MAIN.has(name),
			);
			if (skips) expect(needsOf(jobNamed(name)), name).toContain('changes');
			// A job that needs a skipped job skips too, which would lose its caches.
			else
				for (const need of needsOf(jobNamed(name)))
					if (need !== 'changes')
						expect(KEPT_ON_TESTED_MAIN.has(need), `${name} needs ${need}`).toBe(true);
		}
		expect([...KEPT_ON_TESTED_MAIN].filter((name) => !judged.includes(name))).toEqual([]);
		// The release tells a run that tested its own tree by this job, so it skips for no other reason.
		expect(jobNamed(TESTING_JOB).if).toBe(expression(UNTESTED));
		expect(jobNamed(TESTING_JOB)).not.toHaveProperty('name');
	});

	it('keeps on main each job that saves a cache which pull requests restore, and each job it needs', () => {
		// The shared actions that install packages, browsers and samples save caches too. The kept jobs
		// use each of them, and browser-caches fills the largest.
		const saves = (job: Job) =>
			(job.steps ?? []).some(
				(step) =>
					step.uses?.startsWith('actions/cache@') ||
					isCacheStep(step, 'save') ||
					(step.uses?.startsWith('Swatinem/rust-cache@') && step.with?.['save-if'] !== false) ||
					(step.uses === './.github/actions/city' && step.with?.mode === 'build'),
			);
		const cacheless = needsOf(jobs['ci-passed']).filter((name) => !KEPT_ON_TESTED_MAIN.has(name));
		expect(cacheless.filter((name) => saves(jobNamed(name))).sort()).toEqual(
			Object.keys(SKIPS_WITH_CACHE).sort(),
		);
		const feeds = (name: string): boolean =>
			saves(jobNamed(name)) ||
			[...KEPT_ON_TESTED_MAIN].some(
				(other) => needsOf(jobNamed(other)).includes(name) && feeds(other),
			);
		const FILLS = ['browser-caches'];
		expect([...KEPT_ON_TESTED_MAIN].filter((name) => !feeds(name))).toEqual(FILLS);
		for (const shared of ['playwright-chromium', 'samples'])
			expect(
				(jobNamed('browser-caches').steps ?? []).some(({ uses }) => uses?.endsWith(`/${shared}`)),
				shared,
			).toBe(true);
		// The load pages job then only keeps the city's files: no job serves the pages.
		const steps = jobNamed('load-pages').steps ?? [];
		const city = steps.findIndex(({ uses }) => uses === './.github/actions/city');
		expect(steps[city]?.if).toBeUndefined();
		expect(steps.slice(city + 1).map((step) => step.if)).toEqual([UNTESTED, UNTESTED]);
	});

	it("leaves the marker of a pull request's full run only after every job passed", () => {
		const steps = jobNamed('ci-passed').steps ?? [];
		const judge = steps.findIndex(({ name }) => name === 'Every job passed');
		const marker = steps.findIndex(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
		expect(marker).toBeGreaterThan(judge);
		// A failed step or job that may continue counts as passed, and the marker would then lie.
		expect(steps[judge]?.['continue-on-error']).toBeUndefined();
		for (const name of needsOf(jobs['ci-passed']))
			expect(jobNamed(name), name).not.toHaveProperty('continue-on-error');
		expect(steps[marker]?.with?.name).toBe(treeMarker(expression('needs.changes.outputs.tree')));
		// No status function, so the step runs only after every step before it passed. A
		// documentation-only run tested nothing, and a run of another event is no pull request's.
		const rule =
			"github.event_name == 'pull_request' && needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.tree != ''";
		expect(steps[marker]?.if).toBe(rule);
		expect(steps[marker - 1]?.if).toBe(rule);
		expect(steps[marker]?.with?.overwrite).toBe(true);
		// An upload that fails costs main a full run, and never this check.
		expect(steps[marker]?.['continue-on-error']).toBe(true);
		// The jobs of main's run name the run that tested its tree, as the release and the gate read it.
		const naming = steps.find(({ name }) => name?.includes('tested this tree'));
		expect(naming?.if).toBe(
			"github.event_name == 'push' && needs.changes.outputs.tested == 'true'",
		);
		expect(naming?.run).toContain('$GITHUB_STEP_SUMMARY');
		const name = naming?.name?.replace(expression('needs.changes.outputs.tested_run'), '42') ?? '';
		expect(testerNamed([{ name: 'ci-passed', steps: [{ name, conclusion: 'success' }] }])).toBe(42);
	});

	it.if(Bun.which('jq') !== null)('judges the jobs of each kind of run', () => {
		const script = jobNamed('ci-passed').steps?.find(
			({ name }) => name === 'Every job passed',
		)?.run;
		const all = needsOf(jobs['ci-passed']);
		/** Whether ci-passed passes a run whose jobs passed but for `results`. */
		const passes = (results: Record<string, string>, env: Record<string, string> = {}) => {
			const needs = Object.fromEntries(
				all.map((name) => [name, { result: results[name] ?? 'success', outputs: {} }]),
			);
			const given = {
				MAIN: 'false',
				TESTED: 'false',
				DOCS_ONLY: 'false',
				PASSED: '[]',
				SHADERS_PASSED: 'false',
				...env,
			};
			return (
				Bun.spawnSync(['bash', '-e', '-c', script ?? 'exit 9'], {
					env: { PATH: process.env.PATH, NEEDS: JSON.stringify(needs), ...given },
				}).exitCode === 0
			);
		};
		const skipped = (names: readonly string[]) =>
			Object.fromEntries(names.map((name) => [name, 'skipped']));
		const tests = all.filter((name) => name !== 'changes' && !KEPT_ON_TESTED_MAIN.has(name));
		const main = { MAIN: 'true' };
		const tested = { MAIN: 'true', TESTED: 'true' };
		expect(passes(skipped(tests), tested)).toBe(true);
		// The same skips on any other run are a fault, and so is a skip of the job that decides.
		expect(passes(skipped(tests), main)).toBe(false);
		expect(passes(skipped(tests))).toBe(false);
		expect(passes(skipped(['changes']), tested)).toBe(false);
		// A failed or a cancelled job fails the run whatever its tree.
		expect(passes({ ...skipped(tests), build: 'failure' }, tested)).toBe(false);
		expect(passes({ ...skipped(tests), 'wasm-checks': 'cancelled' }, tested)).toBe(false);
		// Main's own runs skip the commit check, and a pull request's run does not.
		expect(passes(skipped(['commits', 'docs-checks']), main)).toBe(true);
		expect(passes(skipped(['commits', 'docs-checks']))).toBe(false);
		// The shader job skips only when the build job found each of its passes.
		expect(passes(skipped([SHADER_JOB]), { SHADERS_PASSED: 'true' })).toBe(true);
		expect(passes(skipped([SHADER_JOB]))).toBe(false);
	});

	it('tests main in full once a week, off the hour of every other schedule', () => {
		const schedules = workflow.on.schedule ?? [];
		expect(schedules).toHaveLength(1);
		const [minute, hour, day, month, weekday] = (schedules[0]?.cron ?? '').split(' ');
		// GitHub delays the runs of a full hour, when most schedules start.
		expect(Number(minute)).toBeGreaterThan(0);
		expect(Number(hour)).toBeWithin(0, 24);
		expect([day, month]).toEqual(['*', '*']);
		expect(weekday).toMatch(/^[0-6]$/);
		// The event of a scheduled run can lack the repository, and both lookups must still find it.
		for (const [job, id] of [
			['passes', 'passes'],
			['build', 'shader-browser'],
		] as const)
			expect(jobNamed(job).steps?.find((step) => step.id === id)?.env?.DEFAULT_BRANCH, job).toBe(
				expression("github.event.repository.default_branch || 'main'"),
			);
	});

	it('gives every checkout of every workflow a limit and one more try', () => {
		for (const [file, name, steps] of workflowJobs()) {
			const checkouts = steps.filter(({ uses }) => uses?.startsWith('actions/checkout@'));
			for (const [index, step] of checkouts.entries()) {
				const where = `${file} ${name}, checkout ${index + 1}`;
				expect(step['timeout-minutes'], where).toBeGreaterThan(0);
				expect(step['timeout-minutes'], where).toBeLessThanOrEqual(5);
				const first = checkouts[index - (index % 2)];
				const second = checkouts[index - (index % 2) + 1];
				expect(first?.['continue-on-error'], where).toBe(true);
				expect(second, where).toBeDefined();
				expect(steps.indexOf(second as Step), where).toBe(steps.indexOf(first as Step) + 1);
				expect(second?.if, where).toBe(`steps.${first?.id}.outcome == 'failure'`);
				expect(second?.['continue-on-error'], where).toBeUndefined();
				expect(second?.uses, where).toBe(first?.uses);
				expect(second?.with, where).toEqual(first?.with);
			}
		}
	});

	it('gives every bun install a limit of 3 minutes and one more try', () => {
		// The script holds both, and its own test runs it. A job that checks out an older commit
		// cannot count on the script there, so it writes both steps out.
		const action = Bun.YAML.parse(
			readFileSync(join(ROOT, '.github/actions/bun-install/action.yml'), 'utf8'),
		) as { runs: { steps: Step[] } };
		const own = action.runs.steps.flatMap(({ run }) => (run === undefined ? [] : [run]));
		expect(own).toEqual(['bash "$GITHUB_ACTION_PATH/install.sh"']);
		let written = 0;
		for (const [file, name, steps] of workflowJobs())
			for (const [index, step] of steps.entries()) {
				if (!/\bbun install\b/.test(step.run ?? '')) continue;
				const where = `${file} ${name}, step ${index + 1}`;
				const retry = step.if?.match(/^steps\.(\w+)\.outcome == 'failure'$/)?.[1];
				const first = retry === undefined ? step : steps[index - 1];
				const second = retry === undefined ? steps[index + 1] : step;
				expect(first?.id, where).toBeDefined();
				expect(first?.['continue-on-error'], where).toBe(true);
				expect(second?.if, where).toBe(`steps.${first?.id}.outcome == 'failure'`);
				expect(second?.run, where).toBe(first?.run as string);
				expect(step['timeout-minutes'], where).toBeWithin(1, 4);
				written++;
			}
		expect(written % 2).toBe(0);
	});

	it('runs no job on a draft pull request, and the full run once it is marked ready', () => {
		// Marking a draft ready starts a run, and so do the events of a pull request that is ready.
		expect(workflow.on.pull_request?.types).toEqual([
			'opened',
			'synchronize',
			'reopened',
			'ready_for_review',
		]);
		// The two jobs that need no other skip on a draft, and every other job but ci-passed needs one
		// of them, directly or through others, so a draft starts no work.
		const draft = '!github.event.pull_request.draft';
		expect(jobNamed('changes').if).toBe(expression(draft));
		expect(String(jobNamed('commits').if)).toContain(draft);
		const roots = Object.keys(jobs).filter((name) => needsOf(jobs[name]).length === 0);
		expect(roots.sort()).toEqual(['changes', 'commits']);
		// ci-passed still runs, and fails on a draft before it reads any job's result, so a draft
		// cannot merge on a run that tested nothing.
		const first = jobNamed('ci-passed').steps?.[0];
		expect(first?.if).toBe('github.event.pull_request.draft');
		expect(first?.run).toContain('exit 1');
	});

	it('runs only the docs and commit checks when every changed file is documentation', () => {
		expect(jobNamed('changes').outputs?.docs_only).toBe(expression('steps.docs.outputs.docs_only'));
		expect(jobNamed('changes').if).toBe(expression('!github.event.pull_request.draft'));
		for (const name of DOCS_SKIP_ROOTS) expect(needsOf(jobNamed(name)), name).toContain('changes');
		expect(needsOf(jobNamed('docs-checks'))).toEqual(['changes']);
		expect(jobNamed('docs-checks').if).toBe(
			expression("needs.changes.outputs.docs_only == 'true'"),
		);
		// The build and every job after it cascade from a skipped shader-entries, size-base or build.
		expect(needsOf(jobNamed('build'))).toEqual(['shader-entries']);
		// The docs tools read the sources, so the docs checks start none of the build job's files.
		const steps = jobNamed('docs-checks').steps ?? [];
		expect(steps.some(({ run }) => run?.includes('bun run docs:check'))).toBe(true);
		expect(steps.some(({ uses }) => uses === ARCHIVE)).toBe(false);
		// The tests that read documentation pages, and the pages whose sketches a picture test
		// draws, which keeps the full run.
		const runs = steps.map(({ run }) => run ?? '').join('\n');
		for (const test of [
			'tests/lib/physics-guide.test.ts',
			'tests/lib/bun-version.test.ts',
			'tests/lib/release-workflow.test.ts',
			'tools/lib/network-use.test.ts',
			'tools/lib/release.test.ts',
		])
			expect(runs, test).toContain(test);
		const changes = (jobNamed('changes').steps ?? []).map(({ run }) => run ?? '').join('\n');
		expect(changes).toContain('^(skills/|docs/cookbook/)');
		// The docs tools and the preset tables count as documentation.
		expect(changes).toContain(
			'tools/lib/(docs|api-docs|docs-style|first-use-docs|decisions|skills)',
		);
		// The preset table source is engine and bench code, so it keeps the full run.
		expect(changes).not.toContain('preset-docs');
		// Their own unit tests run on the docs-only path.
		for (const test of [
			'tools/lib/docs.test.ts',
			'tools/lib/docs-style.test.ts',
			'tools/lib/api-docs.test.ts',
			'tools/lib/first-use-docs.test.ts',
			'tools/lib/screenshots.test.ts',
			'tools/hooks/check-screenshots.test.ts',
			'tools/lib/shader-library.test.ts',
			'tools/dated-comments.test.ts',
		])
			expect(runs, test).toContain(test);
	});

	it('runs every shard of each numbered matrix once', () => {
		for (const [name, key] of [
			['shader-entries', 'shard'],
			...TIME_SPLIT_JOBS.map((name) => [name, 'shard'] as const),
		] as const) {
			const shards = matrixOf(name)[key] as number[] | string;
			// The plan prints its list from one up, for as many shards as the job's tests need.
			if (typeof shards === 'string') {
				expect(shards, name).toBe(expression(`fromJSON(needs.${SHARD_PLAN}.outputs.${name})`));
				expect(needsOf(jobNamed(name)), name).toContain(SHARD_PLAN);
				expect(jobNamed(SHARD_PLAN).outputs?.[name]).toBe(expression(`steps.plan.outputs.${name}`));
			} else expect(shards, name).toEqual(oneTo(shards.length));
		}
		// The Safari job carries its count beside its shard list.
		const matrix = matrixOf('real-browsers');
		const shards = matrix.shard as number[];
		expect(shards).toEqual(oneTo(shards.length));
		expect(matrix.shards).toEqual([shards.length]);
	});

	it('counts the shards by the tests, the times and the limit, in a job before them', () => {
		// Nobody edits the browser job's count: a new feature's tests bring the shards they need.
		expect(typeof matrixOf('browser').shard).toBe('string');
		const plan = jobNamed(SHARD_PLAN).steps?.find(({ id }) => id === 'plan');
		expect(expanded(plan?.run ?? '')).toBe('bun tools/shard-plan.ts');
	});

	it('lets no job take longer than twenty minutes', () => {
		// The owner's rule for every job, so this has no list of exceptions. A job that needs longer
		// splits, or does less.
		expect(LIMIT_MINUTES).toBe(20);
		expect(overLimit(jobs)).toEqual([]);
		const matrix = (limits: number[]) => ({ include: limits.map((limit) => ({ limit })) });
		const limit = expression('matrix.limit');
		expect(
			overLimit({
				none: {},
				long: { 'timeout-minutes': 21 },
				entry: { 'timeout-minutes': limit, strategy: { matrix: matrix([20, 35]) } },
				short: { 'timeout-minutes': limit, strategy: { matrix: matrix([20, 5]) } },
				choice: { 'timeout-minutes': expression("inputs['drawn-images'] && 30 || 20") },
				step: { 'timeout-minutes': 20, steps: [{ name: 'Wait', 'timeout-minutes': 25 }] },
			}),
		).toEqual([
			'none: no limit',
			'long: 21',
			`entry: ${limit}`,
			`choice: ${expression("inputs['drawn-images'] && 30 || 20")}`,
			'step, Wait: 25',
		]);
	});

	it('gives each page of the daily benchmark a Mac of its own', () => {
		const { jobs: bench } = Bun.YAML.parse(
			readFileSync(join(ROOT, '.github/workflows/bench.yml'), 'utf8'),
		) as { jobs: Record<string, Job> };
		const pages = BENCH_SCENES.length * JOBS_PAGES.length;
		const shards = Array.from({ length: pages }, (_, k) => k + 1);
		expect(bench.shard?.strategy?.matrix?.shard).toEqual(shards);
	});

	it("builds the daily benchmark's pages once for each commit, and never in a shard", () => {
		const text = readFileSync(join(ROOT, '.github/workflows/bench.yml'), 'utf8');
		const { jobs: bench } = Bun.YAML.parse(text) as { jobs: Record<string, Job> };
		const scripts = (job: string) => (bench[job]?.steps ?? []).map((step) => step.run ?? '');
		expect(
			scripts('build').filter((run) => run.includes('load-server.ts bench-pages')),
		).toHaveLength(1);
		const compare = (bench.shard?.steps ?? []).find((step) => step.run?.includes('--compare'));
		expect(compare?.env?.NULL3D_LOAD_PAGES).toBe('prebuilt');
	});

	it('names every job of another workflow that may take longer, and why', () => {
		// A job here either waits, or publishes, or has a cold case that no run may cut off. A job
		// that tests something splits instead, as the newest-nightly job does.
		const longer = [
			// A build of every shader, when the cache is lost.
			'bench.yml, build: 60',
			// A publish cut off halfway is worse than a slow one.
			'release.yml, release: 90',
			'release.yml, publish-npm: 40',
			// The wait until npm serves every package.
			'release.yml, notify-website: 65',
		];
		const over = readdirSync(join(ROOT, '.github/workflows'))
			.filter((file) => file !== 'ci.yml')
			.flatMap((file) => {
				const parsed = Bun.YAML.parse(
					readFileSync(join(ROOT, '.github/workflows', file), 'utf8'),
				) as { jobs: Record<string, Job> };
				return overLimit(parsed.jobs).map((line) => `${file}, ${line}`);
			});
		expect([...new Set(over)].sort()).toEqual(longer.sort());
	});

	it('splits each browser job by time, and checks that every test ran in exactly one shard', () => {
		for (const name of TIME_SPLIT_JOBS) {
			const steps = jobNamed(name).steps ?? [];
			const tests = steps.find(({ run }) => run?.includes('bun run test:browser'));
			// The reporter turns the split on for the job that this names, and takes the shard from
			// Playwright's --shard; weights would only feed the count split that it turns off.
			expect(tests?.env?.[TIME_SHARDS_ENV], name).toBe(name);
			expect(tests?.env?.PWTEST_SHARD_WEIGHTS, name).toBeUndefined();
			expect(tests?.run, name).toContain(
				`--shard=${expression('matrix.shard')}/${expression('strategy.job-total')}`,
			);
			// Each shard hands its record on, also when its tests fail.
			const upload = steps.find(({ with: given }) => given?.path === `${SHARD_RECORDS_DIR}/`);
			expect(upload?.uses, name).toBe('actions/upload-artifact@v4');
			expect(upload?.if, name).toBe(expression('!cancelled()'));
			expect(upload?.with?.name, name).toBe(
				`shard-tests-${expression('github.job')}-${expression('matrix.shard')}`,
			);
			expect(upload?.with?.['if-no-files-found'], name).toBe('error');
		}
		const check = jobNamed(SHARD_CHECK);
		expect(needsOf(check).sort()).toEqual(['build', 'changes', ...TIME_SPLIT_JOBS].sort());
		const download = check.steps?.find(({ uses }) => uses === 'actions/download-artifact@v4');
		expect(download?.with?.pattern).toBe('shard-tests-*');
		const command = check.steps?.find(({ run }) => run?.includes('tools/check-shards.ts'))?.run;
		expect(command).toBe(
			`bun tools/check-shards.ts ${download?.with?.path} ${expression(`${UNTESTED} && 'browser' || ''`)} ${expression("needs.shader-browser.result != 'skipped' && 'shader-browser' || ''")}`,
		);
		// The Playwright config loads the reporter that makes the split.
		expect(readFileSync(join(ROOT, 'tests/playwright.config.ts'), 'utf8')).toContain(
			"'lib/time-shards-reporter.ts'",
		);
	});

	it('runs each test that the shards leave out in a job of its own', () => {
		// The words that the shards leave out: S6's pictures, which need the city's files, and the
		// script-tag test, which needs the CDN build.
		const left = new RegExp(String(workflow.env?.SHARDS_LEAVE_OUT));
		const run = (name: string) =>
			(jobNamed(name).steps ?? []).find(({ run }) => run?.includes('bun run test:browser'))?.run ??
			'';
		expect(run('browser')).toMatch(/--grep-invert "[^"]*\$SHARDS_LEAVE_OUT[^"]*"/);
		expect('the city: s6 on webgpu').toMatch(left);
		expect(jobNamed('browser-city').steps?.some(({ run }) => run?.includes('s6'))).toBe(true);
		expect('cdn-script-tag.spec.ts').toMatch(left);
		expect('cdn.spec.ts a page on a CDN').not.toMatch(left);
		expect(run('browser-cdn')).toContain('cdn-script-tag.spec.ts');
		// One job makes the CDN build, and the test's own job loads it instead of building it.
		expect(hands(jobNamed('cdn-build'), 'cdn-build', 'upload')).toBe(true);
		expect(hands(jobNamed('browser-cdn'), 'cdn-build', 'download')).toBe(true);
		expect(jobNamed('browser-cdn').env?.[CDN_BUILD_SWITCH]).toBe('prebuilt');
	});

	it('compiles every shader in a job of its own, which passes again with the same shaders', () => {
		const env = (workflow as { env?: Record<string, unknown> }).env ?? {};
		const pattern = new RegExp(String(env.SHADER_TESTS));
		// The pattern picks the parts of the spec and no other test, so the browser job's shards keep
		// the test of Safari's Metal fault.
		const spec = 'tests/image/shaders.spec.ts';
		const titles = [
			...readFileSync(join(ROOT, spec), 'utf8').matchAll(
				/^\t?test\((?:'|"|`)(.+?)(?:'|"|`), async/gm,
			),
		].map(([, title]) => String(title));
		expect(titles.filter((title) => pattern.test(title))).toHaveLength(1);
		expect(titles.filter((title) => !pattern.test(title))).toHaveLength(1);
		const testsOf = (name: string) =>
			(jobNamed(name).steps ?? []).find(({ run }) => run?.includes('bun run test:browser'));
		expect(testsOf('browser')?.run).toMatch(/--grep-invert "[^"]*\$SHADER_TESTS[^"]*"/);
		expect(testsOf(SHADER_JOB)?.run).toContain('image/shaders.spec.ts --grep "$SHADER_TESTS"');
		expect(testsOf(SHADER_JOB)?.run).toContain('--workers=1');
		expect(jobNamed(SHADER_JOB)['timeout-minutes']).toBeLessThanOrEqual(20);

		// The build job works the keys out after it builds the modules that they name.
		const build = jobNamed('build').steps ?? [];
		const keys = build.findIndex(({ run }) => run?.includes('tools/lib/shader-browser-passes.ts'));
		const modules = build.findIndex(({ uses }) => uses === './.github/actions/shaders');
		expect(modules).toBeGreaterThan(-1);
		expect(keys).toBeGreaterThan(modules);

		// A shard looks its own key up before its tests, and only a shard whose tests passed saves it.
		// The pass holds the shard's record, which every shard hands on, so the check reads them all.
		const steps = jobNamed(SHADER_JOB).steps ?? [];
		const key = expression(
			"fromJSON(needs.build.outputs.shader-browser-keys)[format('{0}', matrix.shard)]",
		);
		const at = (uses: string) => steps.findIndex((step) => step.uses?.startsWith(uses));
		const run = steps.findIndex(({ run }) => run?.includes('bun run test:browser'));
		const [restore, save] = [at('actions/cache/restore@'), at('actions/cache/save@')];
		expect(restore).toBeLessThan(run);
		expect(save).toBeGreaterThan(run);
		for (const index of [restore, save])
			expect(steps[index]?.with).toEqual({ path: SHARD_RECORDS_DIR, key });
		for (const index of [run, save])
			expect(steps[index]?.if).toBe("steps.passed.outputs.cache-hit != 'true'");

		// A job that skips hands no record on, so the check saves a pass of its own, which the whole
		// job's skip also needs.
		const check = jobNamed(SHARD_CHECK).steps ?? [];
		const checked = check.findIndex(({ uses }) => uses?.startsWith('actions/cache/save@'));
		expect(checked).toBeGreaterThan(
			check.findIndex(({ run }) => run?.includes('tools/check-shards.ts')),
		);
		expect(check[checked]?.if).toBe("needs.shader-browser.result != 'skipped'");
		expect(check[checked]?.with?.key).toBe(
			expression(`fromJSON(needs.build.outputs.shader-browser-keys).${CHECKED}`),
		);
	});

	it("splits the benchmark pages' parity tests into shards that each run once", () => {
		const parity = (matrixOf('bench').include ?? [])
			.map(({ tests }) => /^parity\.spec\.ts --shard=(\d+)\/(\d+)$/.exec(String(tests)))
			.filter((match) => match !== null)
			.map(([, index, count]) => [Number(index), Number(count)]);
		const count = parity[0]?.[1] ?? 0;
		expect(count).toBeGreaterThan(0);
		expect(parity.map(([index]) => index)).toEqual(oneTo(count));
		expect(parity.every(([, total]) => total === count)).toBe(true);
		// Playwright refuses a list of weights of another length than the shard count.
		const weights = String(jobNamed('bench').env?.PWTEST_SHARD_WEIGHTS ?? '').split(':');
		expect(weights.map(Number).every((weight) => weight > 0)).toBe(true);
		expect(weights).toHaveLength(count);
	});

	it("leaves out of the benchmark pages' remaining shard every test that another shard runs", () => {
		const tests = (matrixOf('bench').include ?? []).map(({ tests }) => String(tests));
		const named = tests.flatMap((t) => [...(/^--grep "\$(\w+)"$/.exec(t)?.slice(1) ?? [])]);
		const rest = tests.filter((t) => t.startsWith('--grep-invert'));
		expect(named.length).toBeGreaterThan(0);
		expect(rest).toHaveLength(1);
		for (const name of [...named, 'PARITY_TESTS']) expect(rest[0]).toContain(`$${name}`);
		for (const name of named) expect(jobNamed('bench').env?.[name], name).toBeTruthy();
	});

	it("runs the shader build's determinism check in exactly one job", () => {
		const parts = (matrixOf('rust-tests').include ?? []).filter(
			({ shard }) => shard === 'determinism',
		);
		expect(parts).toHaveLength(1);
		expect(String(parts[0]?.tests)).toContain('--test build');
	});

	it('runs every shard of the shader compiler job once, and tells the test what to compare', () => {
		expect(COMPILER_MATRIX).toBe(expression('fromJSON(needs.passes.outputs.shader-compiler)'));
		expect(jobNamed('passes').outputs?.['shader-compiler']).toBe(
			expression('steps.passes.outputs.shader-compiler'),
		);
		for (const compare of ['sample', 'full'] as Compare[]) {
			const parts = shaderCompilerParts(compare);
			const count = parts.length;
			expect(parts).toEqual(
				oneTo(count).map((part) => ({ part, shard: `${part - 1}/${count}`, compare })),
			);
		}
		// The test reads both from the job's environment (tests/build.rs), under these names.
		const { env } = jobNamed('shader-compiler');
		expect(env?.NULL3D_SHADER_SHARD).toBe(expression('matrix.shard'));
		expect(env?.NULL3D_SHADER_COMPARE).toBe(expression('matrix.compare'));
		const test = readFileSync(join(ROOT, 'crates/null3d-shaders/tests/build.rs'), 'utf8');
		expect(test).toContain('std::env::var("NULL3D_SHADER_COMPARE")');
		expect(test).toContain('value.trim() == "sample"');
	});

	it('compares every build of the shader compiler on the scheduled run and a hand-started one', () => {
		expect(compareOf('schedule')).toBe('full');
		expect(compareOf('workflow_dispatch')).toBe('full');
		for (const event of ['pull_request', 'push', undefined])
			expect(compareOf(event), event).toBe('sample');
	});

	it('gives the packing test the shaders that sketch-shaders compiled, and no cache of its own', () => {
		const PACK = 'test:shader-compiler:pack';
		const job = jobNamed('shader-compiler-plugin');
		const parts = (matrixOf('shader-compiler-plugin').include ?? []).map(({ script }) => script);
		expect(parts.filter((script) => script === PACK)).toHaveLength(1);
		expect(needsOf(job)).toContain('sketch-shaders');
		const steps = job.steps ?? [];
		const download = steps.find(({ with: given }) => given?.name === 'sketch-shaders');
		expect(download?.with?.pattern).toBe('sketch-shaders-*');
		expect(download?.if).toContain(PACK);
		// Compiling them in this job takes longer than its limit.
		expect(download?.['continue-on-error']).toBeUndefined();
		// The pass is this job's one entry in the Actions cache.
		for (const { uses, with: given } of steps)
			if (uses?.startsWith('actions/cache')) expect(given?.path).toBe('target/passed');
	});

	it('packs the packages once, and tests them in every part of the fresh-project test', () => {
		const pack = jobNamed('packages-pack');
		const job = jobNamed('packages');
		expect(commandsOf(pack).map(({ text }) => text)).toContain('bun tests/fresh-project.ts --pack');
		expect(hands(pack, 'packed-packages', 'upload')).toBe(true);
		const upload = pack.steps?.find(({ with: given }) => given?.name === 'packed-packages');
		expect(upload?.with?.paths).toBe(relative(ROOT, PACKED));
		expect(hands(job, 'packed-packages', 'download')).toBe(true);
		expect(needsOf(job)).toContain('packages-pack');
		// Each part of the script runs in one job of the matrix, so a new part cannot stay unrun.
		const runs = commandsOf(job).filter(({ text }) => text.includes('tests/fresh-project.ts'));
		expect(runs.map(({ text }) => text)).toEqual(
			Object.keys(FRESH_PROJECT_PARTS).map((part) => `bun tests/fresh-project.ts --part ${part}`),
		);
		// Both jobs read the WGSL that sketch-shaders compiled, and keep no compiled shader.
		for (const [name, reader] of Object.entries({ 'packages-pack': pack, packages: job })) {
			expect(needsOf(reader), name).toContain('sketch-shaders');
			expect(hands(reader, 'sketch-shaders', 'download'), name).toBe(true);
			for (const { uses } of reader.steps ?? [])
				expect(uses?.startsWith('actions/cache') ?? false, name).toBe(false);
		}
	});

	it('gives the shader compiler, size and package jobs at most 20 minutes', () => {
		for (const name of [
			'shader-compiler',
			'shader-compiler-plugin',
			'size-parts',
			'packages-pack',
			'packages',
		]) {
			const limit = jobNamed(name)['timeout-minutes'];
			expect(limit, name).toBeNumber();
			expect(Number(limit), name).toBeLessThanOrEqual(20);
		}
	});

	it('runs each shard of each sharded Rust test part once', () => {
		const shards = new Map<string, string[]>();
		for (const part of matrixOf('rust-tests').include ?? []) {
			if (part.shard === undefined) continue;
			const list = shards.get(String(part.tests)) ?? [];
			list.push(String(part.shard));
			shards.set(String(part.tests), list);
		}
		expect(shards.size).toBeGreaterThan(0);
		for (const [tests, list] of shards) {
			const numbered = list.filter((shard) => /^\d+\/\d+$/.test(shard));
			const count = Number(numbered[0]?.split('/')[1]);
			expect(numbered.sort(), tests).toEqual(
				Array.from({ length: count }, (_, i) => `${i}/${count}`).sort(),
			);
		}
	});

	it('restores a Rust cache in every job that runs cargo or rustup', () => {
		for (const [name, job] of Object.entries(jobs)) {
			if (!commandsOf(job).some(({ text }) => /\b(?:cargo|rustup)\b/.test(text))) continue;
			const cached = (job.steps ?? []).some(
				({ uses, with: inputs }) =>
					uses?.startsWith('Swatinem/rust-cache@') ||
					// A job that keeps its own target tree restores it under a key of its inputs.
					(uses?.startsWith('actions/cache/restore@') && String(inputs?.path) === 'target'),
			);
			expect(cached, name).toBe(true);
		}
	});

	it("keeps every job that downloads the build job's files from building them again", () => {
		const downloaders = Object.entries(jobs).filter(([, job]) => downloadsBuild(job));
		expect(downloaders.length).toBeGreaterThan(0);
		for (const [name, job] of downloaders)
			expect(job.env?.NULL3D_REQUIRE_FRESH_SHADERS, name).toBe('1');
	});

	it('runs the test that builds every shader in the shader compiler job alone', () => {
		// The determinism check builds a few entries of the same test, which is not the whole set.
		const runs = Object.entries(jobs).flatMap(([name, job]) =>
			commandsOf(job)
				.filter(({ text }) => /-p null3d-shaders --test build\b/.test(text))
				.filter(({ entry }) => entry.shard !== 'determinism')
				.map(() => name),
		);
		expect([...new Set(runs)]).toEqual(['shader-compiler']);
		// The module exports test builds a few entries, among the workspace's tests.
		for (const [name, job] of Object.entries(jobs))
			for (const { text } of commandsOf(job))
				expect(text, name).not.toMatch(/-p null3d-shaders-wasm\b|shader-module-exports/);
	});

	it('builds the production pages in one job, and every other browser job leaves them out', () => {
		const builders = Object.entries(jobs).filter(([, job]) =>
			commandsOf(job).some(
				({ text }) => text.includes('vite build') || text.includes('tools/build-test-pages.ts'),
			),
		);
		expect(builders.map(([name]) => name)).toEqual(['browser-production']);
		for (const [name, job] of Object.entries(jobs)) {
			const browserRuns = commandsOf(job).filter(({ text }) =>
				text.includes('bun run --cwd tests test'),
			);
			if (browserRuns.length === 0) continue;
			const production = browserRuns.every(({ text }) =>
				text.includes('--project "production build'),
			);
			// A job of the production build serves the pages it built; any other job builds none.
			expect(job.env?.NULL3D_PRODUCTION_PAGES, name).toBe(production ? undefined : 'skip');
			if (production)
				for (const { env } of browserRuns)
					expect(env.NULL3D_PRODUCTION_PAGES, name).toBe('prebuilt');
		}
	});

	it('runs each production build test file in one part, which builds every page that it loads', () => {
		const words = (text: unknown) => String(text).split(/\s+/).filter(Boolean);
		const textOf = (file: string) => readFileSync(join(ROOT, 'tests/image', file), 'utf8');
		const parts = combinations(jobNamed('browser-production'));
		// A part runs `later` after `tests`, once the package that those files load has packed.
		const files = parts.flatMap(({ tests, later }) => [...words(tests), ...words(later)]);
		expect(files.toSorted()).toEqual([...PRODUCTION_BUILD_TESTS].sort());
		// Those runs leave out the tests that run alone, so one part names each file that holds any.
		const alone = parts.flatMap((part) => words(part.alone));
		expect(alone.toSorted()).toEqual(
			PRODUCTION_BUILD_TESTS.filter((file) => /\bALONE\b/.test(textOf(file))).toSorted(),
		);
		for (const { pages, tests, later, alone } of parts) {
			const built = words(pages);
			for (const page of built) expect(PRODUCTION_BUILD_PAGES as readonly string[]).toContain(page);
			const own = [...words(tests), ...words(later), ...words(alone)];
			const loadedBy = (page: string) =>
				own.filter((file) => textOf(file).includes(`${page}.html`));
			for (const page of PRODUCTION_BUILD_PAGES)
				if (loadedBy(page).length > 0)
					expect(built, `${loadedBy(page).join(', ')} loads ${page}.html`).toContain(page);
			// A page that no file of the part loads is a build that nothing reads.
			for (const page of built) expect(loadedBy(page), `a test of ${page}.html`).not.toEqual([]);
		}
	});

	it('runs each list of production build tests in a step that only an empty list skips', () => {
		const steps = (jobNamed('browser-production').steps ?? []).filter(({ run }) =>
			run?.includes('test:browser'),
		);
		// A failed test leaves the later steps to run. A failed page build leaves them no page.
		const runsAfterFailure = (list: string) =>
			`matrix.${list} != '' && !cancelled() && steps.pages.outcome == 'success'`;
		const run = (list: string) => `bun run test:browser ${expression(`matrix.${list}`)} --project`;
		expect(steps.map((step) => [step.if, step.run])).toEqual([
			[undefined, `${run('tests')} "production build"`],
			[runsAfterFailure('later'), `${run('later')} "production build"`],
			// One worker, so that no test runs beside a test that runs alone.
			[runsAfterFailure('alone'), `${run('alone')} "production build, alone" --workers=1`],
		]);
	});

	it('fills the browser and sample caches in a job that no other job waits for', () => {
		const filler = jobNamed('browser-caches');
		// It reads which run it is in, and no job waits for it.
		expect(needsOf(filler)).toEqual(['changes']);
		for (const action of ['./.github/actions/playwright-chromium', './.github/actions/samples']) {
			const fill = (filler.steps ?? []).find(({ uses }) => uses === action);
			expect(fill?.with?.['cache-only'], action).toBe('true');
			// A stalled mirror must not fail the run: each job then installs for itself.
			expect(fill?.['continue-on-error'], action).toBe(true);
		}
		for (const [name, job] of Object.entries(jobs))
			if (name !== 'ci-passed') expect(needsOf(job), name).not.toContain('browser-caches');
		// The browser's key is Playwright's version: the package files change far more often.
		const browser = readFileSync(
			join(ROOT, '.github/actions/playwright-chromium/action.yml'),
			'utf8',
		);
		expect(browser).not.toContain('package.json');
	});

	it("runs the specs on the packages' sources, and packs a package only for the CDN test", () => {
		// A spec's bare import of a package resolves to its TypeScript source under the source
		// condition, which the script that starts Playwright passes. Without the condition it resolves
		// to the packed `lib`, which only the pack step makes, for about a minute of every job.
		for (const folder of ['tests', 'bench']) {
			const { scripts } = JSON.parse(readFileSync(join(ROOT, folder, 'package.json'), 'utf8')) as {
				scripts: Record<string, string>;
			};
			expect(scripts.test, folder).toContain('playwright test');
			expect(scripts.test, folder).toContain('--conditions=null3d-source');
		}
		const packing = Object.entries(jobs).flatMap(([name, job]) =>
			(job.steps ?? [])
				.filter(({ run }) => run?.includes('tools/build-package.ts'))
				.map(({ run }) => [name, ...(run?.match(/tools\/build-package\.ts [\w-]+/g) ?? [])]),
		);
		expect(packing).toEqual([['browser-production', 'tools/build-package.ts terrain']]);
	});

	it('makes each load build in a job of its own, which every job that serves it waits for', () => {
		/** The load build of each job, by the folder that its command names. */
		const loadJobs: Record<string, string> = {
			'load-pages': 'bench-pages',
		};
		const builders = Object.entries(jobs).filter(([, job]) =>
			commandsOf(job).some(({ text }) => text.includes('tests/lib/load-server.ts')),
		);
		expect(builders.map(([name]) => name).sort()).toEqual(Object.keys(loadJobs).sort());
		for (const [name, folder] of Object.entries(loadJobs)) {
			const job = jobNamed(name);
			const command = `tests/lib/load-server.ts ${folder}`;
			expect(
				commandsOf(job).some(({ text }) => text.includes(command)),
				name,
			).toBe(true);
			// The builds travel through the archive action, which packs each content once.
			const upload = (job.steps ?? []).find(
				({ uses, with: given }) => uses === ARCHIVE && given?.name === name,
			);
			expect(upload?.with?.mode, name).toBe('upload');
			expect(upload?.with?.link, name).toBe('true');
			expect(upload?.with?.paths, name).toBe(folder);
		}
		// A job that serves load builds downloads at least one, and waits for the job of each.
		const servers = Object.entries(jobs).filter(
			([, job]) => job.env?.NULL3D_LOAD_PAGES === 'prebuilt',
		);
		expect(servers.length).toBeGreaterThan(0);
		for (const [name, job] of servers) {
			const served = Object.keys(loadJobs).filter((load) => hands(job, load, 'download'));
			expect(served.length, name).toBeGreaterThan(0);
			for (const load of served) expect(needsOf(job), name).toContain(load);
		}
	});

	it('lets every size part read the size memo, which the job that judges the parts keeps', () => {
		const cacheStep = (job: string, action: string) =>
			(jobNamed(job).steps ?? []).find(
				({ uses, with: given }) => uses === action && String(given?.path).endsWith('/size-memo'),
			);
		const restore = cacheStep('size-parts', 'actions/cache/restore@v4');
		const save = cacheStep('wasm-checks', 'actions/cache/save@v4');
		expect(restore?.with?.path).toBe(save?.with?.path);
		// Any run's memo serves, so the parts take the newest under the prefix of the key that the
		// judge saves under.
		const prefix = String(restore?.with?.['restore-keys']);
		expect(String(save?.with?.key).startsWith(prefix)).toBe(true);
		expect(needsOf(jobNamed('wasm-checks'))).toContain('size-parts');
		// The base build reads the same memo before it builds, so a base that no run kept compresses
		// only the files whose bytes the memo lacks, not the whole page.
		const baseSteps = jobNamed('size-base').steps ?? [];
		const baseMemo = cacheStep('size-base', 'actions/cache/restore@v4');
		expect(baseMemo?.with?.path).toBe(save?.with?.path);
		expect(baseMemo?.with?.['restore-keys']).toBe(prefix);
		// Only a base that no run kept needs it; a hit builds nothing and downloads no memo.
		expect(baseMemo?.if).toBe("steps.kept.outputs.cache-hit != 'true'");
		const baseBuilds = baseSteps.filter(({ name }) => name?.startsWith('Build the base'));
		expect(baseBuilds.length).toBeGreaterThan(0);
		for (const step of baseBuilds)
			expect(baseSteps.indexOf(baseMemo as Step)).toBeLessThan(baseSteps.indexOf(step));
		// It keeps no memo: a save under the run's key would take that key before the judge's save of
		// the whole build's entries, and the cache refuses a second save under a key.
		expect(cacheStep('size-base', 'actions/cache/save@v4')).toBeUndefined();
		// The parts are always as many: a run whose memo misses most files, whatever the reason, then
		// takes a part a quarter of the 28 minutes that one machine needs for them all.
		expect(matrixOf('size-parts').part).toEqual(oneTo(4));
		expect(needsOf(jobNamed('size-parts'))).toContain('build');
	});

	it("keys the city's cache on every file that its build reads", () => {
		const action = readFileSync(join(ROOT, '.github/actions/city/action.yml'), 'utf8');
		const globs = [...(/hashFiles\(([^)]*)\)/.exec(action)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(
			([, glob]) => glob ?? '',
		);
		const kept = globs.filter((glob) => !glob.startsWith('!')).map(globPattern);
		const dropped = globs
			.filter((glob) => glob.startsWith('!'))
			.map((glob) => globPattern(glob.slice(1)));
		// The build script, the plugin's asset module, and the asset tool that the plugin loads from
		// @null3d/cli/assets, which the package's exports map to its optimizer's index.
		const files = scriptsWithImports([
			'bench/lib/city-files.ts',
			'packages/vite-plugin/src/assets.ts',
			'packages/cli/src/assets/index.js',
		]);
		const missing = [...files].filter(
			(file) =>
				!kept.some((pattern) => pattern.test(file)) ||
				dropped.some((pattern) => pattern.test(file)),
		);
		expect(missing).toEqual([]);
	});

	it('makes git give up on a stalled transfer, so a checkout tries its fetch again', () => {
		const env = (workflow as { env?: Record<string, unknown> }).env ?? {};
		expect(Number(env.GIT_HTTP_LOW_SPEED_LIMIT)).toBeGreaterThan(0);
		expect(Number(env.GIT_HTTP_LOW_SPEED_TIME)).toBeGreaterThan(0);
	});

	it('gives each download of the real-browser job a limit of its own and one more try', () => {
		downloadsRetry('real-browsers');
	});

	it('caps how long a real-browser runner page may send nothing, at several heartbeats', () => {
		const runs = (jobNamed('real-browsers').steps ?? []).filter(({ run }) =>
			run?.includes('bun tests/real-browsers.ts'),
		);
		expect(runs).toHaveLength(1);
		const cap = Number(runs[0]?.run?.match(/--quiet-cap (\d+)/)?.[1]);
		expect(cap).toBeGreaterThanOrEqual(4 * HEARTBEAT_SECONDS);
	});

	function downloadsRetry(name: string): void {
		const steps = jobNamed(name).steps ?? [];
		const downloads = steps.filter(
			({ uses, with: given }) =>
				(uses === './.github/actions/archive' || uses === './.github/actions/city') &&
				given?.mode === 'download',
		);
		const firsts = downloads.filter((step) => step.id !== undefined);
		expect(firsts.length, name).toBeGreaterThan(0);
		for (const first of firsts) {
			expect(first['timeout-minutes'], `${name} ${first.id}`).toBeGreaterThan(0);
			expect(first['continue-on-error'], `${name} ${first.id}`).toBe(true);
			const retry = steps[steps.indexOf(first) + 1];
			expect(retry?.if, `${name} ${first.id}`).toBe(`steps.${first.id}.outcome == 'failure'`);
			expect(retry?.uses, `${name} ${first.id}`).toBe(first.uses);
			expect(retry?.with, `${name} ${first.id}`).toEqual(first.with);
			expect(retry?.['timeout-minutes'], `${name} ${first.id}`).toBeGreaterThan(0);
		}
		// Every download is a first try or the retry of one.
		expect(downloads, name).toHaveLength(2 * firsts.length);
	}

	it('builds the city in the load pages job, which every job that downloads the city waits for', () => {
		const cityMode = (job: Job) =>
			(job.steps ?? []).find(({ uses }) => uses === './.github/actions/city')?.with?.mode;
		const builders = Object.entries(jobs).filter(([, job]) => cityMode(job) === 'build');
		// The benchmark pages bundle the city's files, so the job that builds them builds the city too.
		expect(builders.map(([name]) => name)).toEqual(['load-pages']);
		const readers = Object.entries(jobs).filter(([, job]) => cityMode(job) === 'download');
		expect(readers.length).toBeGreaterThan(0);
		for (const [name, job] of readers) expect(needsOf(job), name).toContain('load-pages');
	});

	it("keeps the build job's WebAssembly files in the cache, under the build script's own key", () => {
		const steps = jobNamed('build').steps ?? [];
		const key = steps.find(({ id }) => id === 'wasm-key');
		expect(key?.run).toContain('bun tools/build-wasm.ts --cache-key');
		const cacheOf = (action: string) =>
			steps.find(
				({ uses, with: given }) =>
					uses === action && String(given?.path).endsWith('/wasm-artifacts'),
			);
		const restore = cacheOf('actions/cache/restore@v4');
		const save = cacheOf('actions/cache/save@v4');
		expect(String(restore?.with?.key)).toContain('steps.wasm-key.outputs.key');
		expect(save?.with?.key).toBe(restore?.with?.key);
		// The restore comes before the build that copies the files from it, and the save after.
		const at = (step: Step | undefined) => steps.indexOf(step as Step);
		const build = steps.findIndex(({ name }) =>
			/WebAssembly files that the test pages need/.test(name ?? ''),
		);
		expect(at(restore)).toBeLessThan(build);
		expect(at(save)).toBeGreaterThan(build);
		// A miss restores the newest earlier folder, whose entries the build checks one by one, and
		// the folder keeps only this build's entries before it is saved, so it does not grow.
		const prefix = String(restore?.with?.['restore-keys']);
		expect(prefix.length).toBeGreaterThan(0);
		expect(String(save?.with?.key).startsWith(prefix)).toBe(true);
		const trim = steps.find(({ run }) => run?.includes('bun tools/build-wasm.ts --keep-current'));
		expect(at(trim)).toBeGreaterThan(build);
		expect(at(trim)).toBeLessThan(at(save));
		expect(trim?.if).toBe(save?.if);
	});

	it('answers each pull request to main and each push to main', () => {
		// A pull request's run judges the work before it merges, so it takes GitHub's default events,
		// opened, every new push and reopened, and the marking of a draft as ready, whose draft runs
		// skipped every job (D-446). No path filter, since ci-passed must answer each one; a
		// documentation-only pull request skips the heavy jobs inside the run instead (D-413).
		expect(Object.keys(workflow.on).sort()).toEqual([
			'pull_request',
			'push',
			'schedule',
			'workflow_dispatch',
		]);
		expect(workflow.on.push?.branches).toEqual(['main']);
		expect(workflow.on.pull_request).toEqual({
			branches: ['main'],
			types: ['opened', 'synchronize', 'reopened', 'ready_for_review'],
		});
		// Each pull request has one group and main has one, and a run started by hand or by the
		// schedule a group of its own, so no push cancels or replaces it.
		expect(workflow.concurrency.group).toBe(
			`ci-${expression("github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.event_name == 'push' && 'main' || github.run_id")}`,
		);
	});

	it("gives a fork's pull request no secret and no write access", () => {
		// A pull request from a fork runs the fork's code. GitHub gives its run a read-only token, and
		// a job that read a secret or wrote to the repository would hand either to that code.
		const text = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
		expect(text).not.toMatch(/\bsecrets\./);
		for (const [name, job] of Object.entries(jobs)) {
			const granted = Object.values(
				(job as { permissions?: Record<string, string> }).permissions ?? {},
			);
			if (granted.includes('write'))
				expect(String(job.if), name).toContain("github.event_name == 'push'");
		}
	});

	/** The step of a job that uploads the pictures an image test drew. */
	const drawnUpload = (job: Job): Step | undefined =>
		(job.steps ?? []).find(
			({ uses, with: given }) =>
				uses === 'actions/upload-artifact@v4' &&
				String(given?.name ?? '').startsWith('drawn-images-'),
		);

	it('keeps the pictures of a shard that passes only when a run started by hand asks', () => {
		// CI's software GPU draws a picture reference. A shard saves its pictures only when it fails,
		// so a run asks for the others with this input, which an ordinary run leaves off.
		expect(workflow.on.workflow_dispatch?.inputs?.['drawn-images']).toMatchObject({
			type: 'boolean',
			default: false,
		});
		const asked = expression("inputs['drawn-images'] && '1' || ''");
		for (const name of ['browser', 'browser-city']) {
			const step = (jobNamed(name).steps ?? []).find(({ run }) =>
				run?.includes('bun run test:browser'),
			);
			expect(step?.env?.NULL3D_TAKE_IMAGES, name).toBe(asked);
		}
	});

	it('hands on the drawings under the head and the shard, also when the shard fails', () => {
		// A reference holds only for the tree that drew it, so the name carries the head. The step
		// keeps running whatever the shard's result, a cancelled one included: a shard that runs
		// out of time after drawing its pictures is exactly the one whose drawings are hardest to
		// repeat, and a job stops at its time limit instead of failing a step.
		const afterFailure = expression("always() && inputs['drawn-images']");
		for (const [job, part] of [
			['browser', `browser-shard-${expression('matrix.shard')}`],
			['browser-city', 'city'],
		] as const) {
			const step = drawnUpload(jobNamed(job));
			expect(step?.if, job).toBe(afterFailure);
			expect(String(step?.with?.name), job).toBe(
				`drawn-images-${expression('github.sha')}-${part}`,
			);
			expect(String(step?.with?.path), job).toBe('test-results/drawn/');
		}
	});

	it('leaves the drawings out of the failure upload, so one image never arrives twice', () => {
		// The review accepts each reference once, and it refuses two candidates that would write it.
		for (const name of ['browser', 'browser-city']) {
			const failure = (jobNamed(name).steps ?? []).find(
				({ uses, if: condition }) =>
					uses === 'actions/upload-artifact@v4' && condition === 'failure()',
			);
			expect(String(failure?.with?.path), name).toContain('!test-results/drawn/**');
		}
	});

	it('cancels a run in progress on a newer push, and never one started by hand or the schedule', () => {
		// A newer push to a pull request, or to main, holds every change of the older one, so only the
		// newest run's result counts. A run started by hand asks for that run's own result, and the
		// weekly run is the one full test of the week that a merge must not end.
		expect(workflow.concurrency['cancel-in-progress']).toBe(
			expression("github.event_name == 'pull_request' || github.event_name == 'push'"),
		);
	});

	it('runs every check of docs-and-tools after a failed one, once its setup has passed', () => {
		// A failed check would otherwise stop the job, and hide every fault in the checks after it.
		const steps = jobNamed('docs-and-tools').steps ?? [];
		const setup = steps.findIndex(({ id }) => id === 'setup');
		expect(setup).toBeGreaterThan(0);
		const checks = steps.slice(setup + 1).filter(({ uses }) => uses !== 'actions/cache/save@v4');
		expect(checks.length).toBeGreaterThan(0);
		for (const step of checks)
			expect(step.if, step.name ?? step.run ?? step.uses).toBe(
				expression("!cancelled() && steps.setup.outcome == 'success'"),
			);
	});

	it('limits every transfer through the archive action to a few minutes', () => {
		// A stalled upload otherwise holds its job, and the runs queued behind it, until the job's limit.
		for (const [name, job] of Object.entries(jobs))
			for (const step of job.steps ?? [])
				if (step.uses === './.github/actions/archive') {
					expect(step['timeout-minutes'], name).toBeGreaterThan(0);
					expect(step['timeout-minutes'], name).toBeLessThanOrEqual(6);
				}
	});

	it("moves the build job's files and the load builds only through the archive action", () => {
		expect(hands(jobNamed('build'), 'page-wasm', 'upload')).toBe(true);
		for (const [name, job] of Object.entries(jobs))
			for (const { uses, with: given } of job.steps ?? [])
				if (
					uses?.startsWith('actions/') &&
					['page-wasm', 'load-pages'].includes(String(given?.name))
				)
					expect.unreachable(`${name} moves ${given?.name} without the archive action`);
	});

	it('gives every job that serves the pages the compiled WGSL of every share', () => {
		// A job that compiled the add-ons' materials itself spent minutes before its first page of
		// them could start, past that page's limit.
		const compiler = jobNamed('sketch-shaders');
		const shares = ((compiler.strategy?.matrix?.share ?? []) as unknown[]).map(String);
		const count = Number(shares[0]?.split('/')[1]);
		expect(count).toBeGreaterThan(1);
		expect(shares).toEqual(oneTo(count).map((part) => `${part}/${count}`));
		const uploads = (compiler.steps ?? []).filter(
			({ uses, with: given }) => uses === ARCHIVE && given?.mode === 'upload',
		);
		expect(uploads.map(({ with: given }) => String(given?.name))).toEqual([
			`sketch-shaders-${expression('steps.keys.outputs.part')}`,
		]);
		const pages =
			/\b(?:test:browser(?!-)|test:bench|bench:allocation|tests\/real-browsers\.ts|tests\/lib\/load-server\.ts)\b/;
		const serving = Object.entries(jobs).filter(([, job]) =>
			(job.steps ?? []).some(({ run }) => run !== undefined && pages.test(run)),
		);
		expect(serving.length).toBeGreaterThan(5);
		for (const [name, job] of serving) {
			expect(needsOf(job), name).toContain('sketch-shaders');
			const download = (job.steps ?? []).find(
				({ uses, with: given }) =>
					uses === ARCHIVE && given?.mode === 'download' && given?.name === 'sketch-shaders',
			);
			expect(download?.with?.pattern, name).toBe('sketch-shaders-*');
		}
	});

	it('names in each pass key every script that its part starts, with their imports', () => {
		const hashes = passHashGlobs();
		let reads = 0;
		for (const [name, { hashes: names }] of Object.entries(PASS_KEYED)) {
			const job = jobNamed(name);
			const globs = names.flatMap((hash) => hashes.get(hash) ?? []);
			expect(globs.length, name).toBeGreaterThan(0);
			const patterns = globs.map(globPattern);
			const started = commandsOf(job).flatMap(({ text, env }) => {
				const named = [...text.matchAll(SCRIPT_PATH)].map(([, path]) => path ?? '');
				// The shader crate's build tests start their scripts when they build through the compiler.
				const compiles =
					/cargo .*-p null3d-shaders\b/.test(text) &&
					(text.includes('NULL3D_SHADER_COMPILER=') || env.NULL3D_SHADER_COMPILER !== undefined);
				return [...named, ...(compiles ? RUST_STARTED_SCRIPTS : [])];
			});
			const files = scriptsWithImports(started.filter((path) => existsSync(join(ROOT, path))));
			const missing = [...files].filter(
				(file) => !file.startsWith(GENERATED) && !patterns.some((pattern) => pattern.test(file)),
			);
			expect(missing, name).toEqual([]);
			// A file or a folder that a script reads by its path from the script's own folder.
			const read = [...files].flatMap((file) =>
				file.startsWith(GENERATED) ? [] : filesReadBeside(file),
			);
			const unkeyed = read.filter(
				(path) =>
					!path.startsWith(GENERATED) &&
					!patterns.some((pattern) => pattern.test(path) || pattern.test(`${path}/x`)),
			);
			expect(unkeyed, name).toEqual([]);
			reads += read.length;
			// A part that reads the build job's shader modules names the files they are built from.
			if ([...files].some((file) => file.startsWith(GENERATED)))
				expect(globs, name).toEqual(
					expect.arrayContaining(['crates/null3d-shaders/**', 'tools/shaders.ts']),
				);
		}
		expect(reads).toBeGreaterThan(0);
	});

	it("names in the Rust tests' key every file outside the crates that the crates' code names", () => {
		// A path such as "../../packages/engine/src/errors/codes.ts" counts from the file that names
		// it, as include_str! reads it, or from its crate, as a path joined to the crate's folder does.
		const patterns = (passHashGlobs().get('rust-workspace') ?? []).map(globPattern);
		expect(patterns.length).toBeGreaterThan(0);
		const named = new Set<string>();
		for (const file of filesBelow('crates').filter((path) => path.endsWith('.rs'))) {
			const crate = file.split('/').slice(0, 2).join('/');
			const text = readFileSync(join(ROOT, file), 'utf8');
			for (const [, path = ''] of text.matchAll(/"\/?((?:\.\.\/)+[\w@./-]+)"/g))
				for (const base of [dirname(file), crate]) {
					const target = relative(ROOT, resolve(ROOT, base, path));
					if (
						target !== '' &&
						!target.startsWith('..') &&
						!target.startsWith('crates/') &&
						existsSync(join(ROOT, target))
					)
						named.add(target);
				}
		}
		expect(named.size).toBeGreaterThan(0);
		const missing = [...named].filter(
			(file) => !patterns.some((pattern) => pattern.test(file) || pattern.test(`${file}/x`)),
		);
		expect(missing).toEqual([]);
	});

	it('gives every part of the Rust tests one cache of the built dependencies, which one part saves', () => {
		// A cache of the whole target folder reached 16 GB: each part took 5 to 9 minutes to restore
		// it and then compiled for as long as with no cache.
		const steps = jobNamed('rust-tests').steps ?? [];
		for (const { uses, with: given } of steps)
			if (uses?.startsWith('actions/cache')) expect(given?.path).toBe('target/passed');
		const caches = steps.filter(({ uses }) => uses?.startsWith('Swatinem/rust-cache@'));
		expect(caches).toHaveLength(1);
		const given = caches[0]?.with ?? {};
		expect(String(given['shared-key'])).not.toBe('');
		expect(String(given['shared-key'])).not.toContain('matrix.');
		expect(given['cache-targets']).toBeUndefined();
		const saver = /matrix\.id == '([\w-]+)'/.exec(String(given['save-if']))?.[1];
		const parts = combinations(jobNamed('rust-tests'));
		expect(parts.filter(({ id }) => id === saver)).toHaveLength(1);
	});

	it('deals the Rust tests to parts that hold every share once', () => {
		const shares = combinations(jobNamed('rust-tests')).flatMap(({ partition }) =>
			partition === undefined ? [] : [String(partition)],
		);
		expect(shares).toEqual(oneTo(shares.length).map((part) => `count:${part}/${shares.length}`));
	});

	it("searches the caches of any compiler in a step of its own, after main's of this one", () => {
		const files = ['.github/actions/shaders/action.yml', '.github/workflows/ci.yml'];
		for (const file of files) {
			const text = readFileSync(join(ROOT, file), 'utf8');
			const parsed = Bun.YAML.parse(text) as { runs?: { steps: Step[] }; jobs?: typeof jobs };
			const steps = parsed.runs?.steps ?? parsed.jobs?.['shader-entries']?.steps ?? [];
			const keys = (step: Step) => String(step.with?.['restore-keys'] ?? '');
			const any = steps.filter((step) => keys(step).includes('any-stamp-keys'));
			expect(any).toHaveLength(1);
			expect(keys(any[0] as Step)).not.toContain('.stamp-keys');
			const first = steps.find((step) => keys(step).includes('.stamp-keys'));
			expect(steps.indexOf(first as Step)).toBeLessThan(steps.indexOf(any[0] as Step));
			expect(any[0]?.if).toContain(`steps.${first?.id}.outputs.cache-matched-key == ''`);
		}
	});

	it('saves no cache under a key that a restore of its job or its shared action found', () => {
		const files = filesBelow('.github/actions').filter((file) => /\/action\.ya?ml$/.test(file));
		const actions = sharedActions(
			Object.fromEntries(files.map((file) => [file, readFileSync(join(ROOT, file), 'utf8')])),
		);
		const saving = files.filter((file) =>
			readFileSync(join(ROOT, file), 'utf8').includes('actions/cache/save@'),
		);
		expect(Object.keys(actions)).toEqual(expect.arrayContaining(saving));
		expect(unguardedSaves({ ...jobs, ...actions }, workflow.env)).toEqual([]);
	});

	it("reads the saves of a shared action's own steps", () => {
		const action = `runs:
  using: composite
  steps:
    - id: restore
      uses: actions/cache/restore@v4
      with:
        key: samples-\${{ hashFiles('lock.json') }}
    - uses: actions/cache/save@v4
      if: env.SAVE_CACHES == 'true'
      with:
        key: samples-\${{ hashFiles('lock.json') }}
`;
		const saves = unguardedSaves(sharedActions({ 'samples/action.yml': action }));
		expect(saves).toEqual([
			`samples/action.yml: samples-\${{ hashFiles('lock.json') }} after restore`,
		]);
		const guarded = action.replace(
			"== 'true'\n",
			"== 'true' && steps.restore.outputs.cache-hit != 'true'\n",
		);
		expect(unguardedSaves(sharedActions({ 'samples/action.yml': guarded }))).toEqual([]);
	});

	it('counts the rule that skips a save only where each branch of its condition holds it', () => {
		const key = 'built-files-1';
		const restore: Step = { id: 'target', uses: 'actions/cache/restore@v4', with: { key } };
		const listed = (condition: string) =>
			unguardedSaves({
				tests: {
					steps: [
						restore,
						{ name: 'Save', uses: 'actions/cache/save@v4', if: condition, with: { key } },
					],
				},
			}).length > 0;
		const rule = "steps.target.outputs.cache-hit != 'true'";
		for (const condition of [
			`env.SAVE_CACHES == 'true' && ${rule} || github.event_name == 'push'`,
			`${rule} || always()`,
			`env.SAVE_CACHES == 'true' || ${rule}`,
			`(${rule} || always()) && env.SAVE_CACHES == 'true'`,
			`format('{0}', ${rule})`,
		])
			expect(listed(condition), condition).toBe(true);
		for (const condition of [
			rule,
			expression(`always() && ${rule}`),
			`(github.event_name == 'push' || env.SAVE_CACHES == 'true') && ${rule}`,
			`(env.A == 'true' && ${rule}) || (${rule} && env.B == 'true')`,
			`((${rule}))`,
		])
			expect(listed(condition), condition).toBe(false);
	});

	it('pairs a save with the restore of its key in each form that the workflow writes a key', () => {
		const key = `built-files-${expression('needs.passes.outputs.build')}-${expression('matrix.id')}`;
		const forms = {
			'the same text': key,
			'the restore step output': expression('steps.target.outputs.cache-primary-key'),
			'an expression without spaces': key.replaceAll('${{ ', '${{').replaceAll(' }}', '}}'),
			'a variable of the job': expression('env.TARGET_KEY'),
			'a variable of the workflow': expression('env.WORKFLOW_KEY'),
			'a key that format() builds': expression(
				"format('built-files-{0}-{1}', needs.passes.outputs.build, matrix.id)",
			),
			'a part that one branch leaves out': `${key}${expression("failure() && format('-partial-{0}', github.run_attempt) || ''")}`,
		};
		const restore: Step = { id: 'target', uses: 'actions/cache/restore@v4', with: { key } };
		const run = (save: Step) =>
			unguardedSaves(
				{ tests: { env: { TARGET_KEY: key }, steps: [restore, save] } },
				{ WORKFLOW_KEY: key },
			);
		for (const [form, written] of Object.entries(forms)) {
			const save: Step = { name: 'Save', uses: 'actions/cache/save@v4', with: { key: written } };
			expect(run(save), form).toEqual(['tests: Save after target']);
			expect(run({ ...save, if: "steps.target.outputs.cache-hit != 'true'" }), form).toEqual([]);
		}
		const attempt = `${key}-${expression('github.run_attempt')}`;
		expect(run({ name: 'Save', uses: 'actions/cache/save@v4', with: { key: attempt } })).toEqual(
			[],
		);
	});

	it('leaves the image references that a job does not read out of its checkout', () => {
		// The references are most of a checkout. These jobs read every set, as the reference check
		// does, or check out history, which a sparse checkout would leave without its files.
		const whole = new Set([
			'changes',
			'commits',
			'docs-checks',
			'docs-and-tools',
			'generated-branch',
			'size-base',
			'wasm-checks',
		]);
		const references = 'tests/image/references';
		for (const [name, job] of Object.entries(jobs)) {
			const checkout = (job.steps ?? []).find(({ uses }) => uses?.startsWith('actions/checkout@'));
			if (!checkout || whole.has(name)) continue;
			const sparse = String(checkout.with?.['sparse-checkout'] ?? '');
			expect(sparse, name).toContain(`!/${references}/`);
			// The browser tests read the software GPU's set, and real browsers the real GPU's.
			if (name.startsWith('browser'))
				expect(sparse, name).not.toContain(`!/${references}/chromium-swiftshader/`);
			if (name === 'real-browsers')
				expect(sparse, name).not.toContain(`!/${references}/chrome-real-gpu/`);
		}
	});
});
