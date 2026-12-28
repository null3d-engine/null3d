// Finds the pull request's run of CI that tested a tree, so that main's run need not test the same
// files again (D-523 in .dev/decisions). A pull request's run tests GitHub's merge of it into main.
// When main has not moved since, the commit that the merge puts on main holds that same tree. A
// passing run leaves an artifact named by the tree, and main's run skips its test jobs when it finds
// one that counts. The release and the gate follow main's run to the run that tested its tree.
//   bun tools/lib/tested-tree.ts --find <tree>       prints tested= and run= lines, for
//                                                    $GITHUB_OUTPUT, as CI's changes job runs it
//   bun tools/lib/tested-tree.ts --release <commit>  fails unless a full run of CI passed on the
//                                                    commit, as the Release workflow runs it
// It needs the GitHub CLI, imports no package and reads GITHUB_REPOSITORY.
import { join } from 'node:path';
import { ghAsync } from './gh.ts';

/** The workflow whose runs test a tree. */
const WORKFLOW = '.github/workflows/ci.yml';

/** The name of the artifact that a pull request's passing run leaves for its tree. */
export const treeMarker = (tree: string) => `passed-tree-${tree}`;

/** Asks the REST API for a path below the repository, and gives its answer. */
export type Api = (path: string) => Promise<unknown>;

/** The parts of an artifact that the lookup reads, as the API gives them. */
interface Artifact {
	name: string;
	expired: boolean;
	workflow_run?: { id: number; repository_id: number; head_repository_id: number } | null;
}

/** The parts of a workflow run that the lookups read, as the API gives them. */
export interface Run {
	id: number;
	path: string;
	event: string;
	status: string;
	conclusion: string | null;
	created_at?: string;
	html_url?: string;
	repository?: { id: number } | null;
	head_repository?: { id: number } | null;
}

/** The parts of a run's job that show which run tested its tree. */
export interface Job {
	name: string;
	conclusion?: string | null;
	steps?: { name: string; conclusion?: string | null }[];
}

/** True when `run` is a run of CI for a pull request from a branch of this repository. */
const isOwnPullRun = (run: Run) =>
	run.path === WORKFLOW &&
	run.event === 'pull_request' &&
	run.repository != null &&
	run.head_repository?.id === run.repository.id;

/**
 * True when `run` is evidence that its tree passed: CI passed for a pull request from a branch of
 * this repository. A fork's run runs the fork's own workflow file, which can leave an artifact of
 * any name.
 */
export const provesTree = (run: Run) =>
	isOwnPullRun(run) && run.status === 'completed' && run.conclusion === 'success';

/** How long a lookup waits for an answer that can still come. */
export interface Patience {
	/** The wait between two looks, in ms. */
	waitMs: number;
	/** The looks at a run that has left its artifact and has not ended yet. */
	closing: number;
	/** The looks for an artifact that the API does not list. */
	missing: number;
}

/**
 * CI's patience: a minute for a run to end, and ten seconds for its artifact to show. A merge starts
 * main's run 5 to 6 s after the pull request's run passes, which can still be closing then.
 */
const PATIENCE: Patience = { waitMs: 5000, closing: 13, missing: 3 };

/** The pull request's run that passed on `tree`, or none. An API error passes to the caller. */
export async function runThatTested(
	tree: string,
	api: Api,
	patience: Patience = PATIENCE,
): Promise<Run | undefined> {
	const name = treeMarker(tree);
	for (let look = 1; ; look++) {
		const { artifacts } = (await api(
			`actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`,
		)) as { artifacts: Artifact[] };
		let closing = false;
		for (const { name: found, expired, workflow_run: from } of artifacts) {
			if (found !== name || expired || !from || from.head_repository_id !== from.repository_id)
				continue;
			const run = (await api(`actions/runs/${from.id}`)) as Run;
			if (provesTree(run)) return run;
			closing ||= isOwnPullRun(run) && run.status !== 'completed';
		}
		if (look >= (closing ? patience.closing : patience.missing)) return undefined;
		await Bun.sleep(patience.waitMs);
	}
}

/** The lines that CI's changes job writes to its outputs. Any fault counts as an untested tree. */
export async function findLines(tree: string, api: Api, patience?: Patience): Promise<string[]> {
	try {
		if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error(`"${tree}" is no tree's hash`);
		const run = await runThatTested(tree, api, patience);
		if (run) return ['tested=true', `run=${run.id}`];
		console.error(`no pull request's run passed on the tree ${tree}: the full run`);
	} catch (e) {
		console.error(`the lookup of ${tree} failed, so this is the full run: ${(e as Error).message}`);
	}
	return ['tested=false', 'run='];
}

/** The job of CI that names, in a step, the run that tested its run's tree. */
const NAMING_JOB = 'ci-passed';
/** That step's name, which holds the run's number. The workflow's test holds the two together. */
const NAMING_STEP = /^The pull request's run (\d+) tested this tree$/;

/**
 * A job that runs in every run that tests its own tree, and skips only for a tested tree. A push's
 * run without it that names no other run proves nothing.
 */
export const TESTING_JOB = 'docs-and-tools';

/**
 * The number of the pull request's run that tested the tree of the run with these jobs, or none when
 * the run tested the tree itself.
 */
export function testerNamed(jobs: readonly Job[]): number | undefined {
	for (const { name, steps } of jobs)
		if (name === NAMING_JOB)
			for (const step of steps ?? []) {
				const id = NAMING_STEP.exec(step.name)?.[1];
				if (id && step.conclusion === 'success') return Number(id);
			}
	return undefined;
}

/** Every job of a run's newest attempt. GitHub answers pages of 100 jobs with errors at times. */
export async function jobsOf(run: number, api: Api): Promise<Job[]> {
	const jobs: Job[] = [];
	for (let page = 1; ; page++) {
		const answer = (await api(
			`actions/runs/${run}/jobs?filter=latest&per_page=50&page=${page}`,
		)) as { total_count: number; jobs: Job[] };
		jobs.push(...answer.jobs);
		if (answer.jobs.length === 0 || jobs.length >= answer.total_count) return jobs;
	}
}

/** A full run that passed on a commit, and the run that tested its tree when that is another one. */
export interface FullRun {
	run: Run;
	tester?: Run;
}

/** The events whose runs test main's own commit: a merge, the weekly schedule, or a person. */
const FULL_EVENTS = ['push', 'schedule', 'workflow_dispatch'];

/**
 * The full run of CI that passed on `commit`. A cancelled run proves nothing either way, so the
 * newest other run decides, and one that failed or still runs stops the release. A push's run that
 * skipped its test jobs counts through the pull request's run that it names, which must still stand
 * as passed. One that skipped them and names no run counts for nothing.
 */
export async function fullRunOf(commit: string, api: Api): Promise<FullRun> {
	const { workflow_runs: listed } = (await api(
		`actions/workflows/ci.yml/runs?head_sha=${commit}&per_page=100`,
	)) as { workflow_runs: Run[] };
	const [run] = listed
		.filter(({ event, conclusion }) => FULL_EVENTS.includes(event) && conclusion !== 'cancelled')
		.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
	if (run?.conclusion !== 'success')
		throw new Error(
			`the newest full CI run of ${commit} that was not cancelled is ${run ? `${run.id}, which concluded "${run.conclusion ?? run.status}"` : 'none'}`,
		);
	if (run.event !== 'push') return { run };
	const jobs = await jobsOf(run.id, api);
	const id = testerNamed(jobs);
	if (id === undefined) {
		if (!jobs.some(({ name, conclusion }) => name === TESTING_JOB && conclusion === 'success'))
			throw new Error(`CI run ${run.id} ran no ${TESTING_JOB} job and names no run that tested it`);
		return { run };
	}
	const tester = (await api(`actions/runs/${id}`)) as Run;
	if (!provesTree(tester))
		throw new Error(
			`CI run ${run.id} skipped its tests for those of run ${id}, which now stands as ${tester.event} ${tester.conclusion ?? tester.status}`,
		);
	return { run, tester };
}

/** The API of a repository through the GitHub CLI, which asks again after a server's error. */
export const repositoryApi =
	(repository: string): Api =>
	async (path) =>
		JSON.parse(
			await ghAsync(['api', `repos/${repository}/${path}`], join(import.meta.dirname, '../..')),
		);

if (import.meta.main) {
	const [mode, value] = process.argv.slice(2);
	const repository = process.env.GITHUB_REPOSITORY;
	if (!repository) throw new Error('set GITHUB_REPOSITORY, as CI does');
	const api = repositoryApi(repository);
	if (mode === '--find') {
		for (const line of await findLines(value ?? '', api)) console.log(line);
	} else if (mode === '--release' && value) {
		try {
			const { run, tester } = await fullRunOf(value, api);
			console.log(`CI run ${run.id} (${run.event}) passed on ${value}: ${run.html_url}`);
			if (tester)
				console.log(
					`Its test jobs skipped, because the pull request's run ${tester.id} passed on the same tree: ${tester.html_url}`,
				);
		} catch (e) {
			console.log(
				`::error::${(e as Error).message}. Start a full run with gh workflow run ci.yml --ref main, then release the commit it ran on.`,
			);
			process.exit(1);
		}
	} else {
		console.error('usage: bun tools/lib/tested-tree.ts --find <tree> | --release <commit>');
		process.exit(2);
	}
}
