// Refreshes the test times that split CI's browser tests into shards, and models the split that they
// make:
//   bun run test:browser-times                 take each test's median time in the last CI
//                                              runs that passed and ran the browser job, and print
//                                              the modelled shards
//   bun run test:browser-times --write         also write those times to tests/shard-times.json
//   bun run test:browser-times --write --add   keep the recorded times, and write only the times of
//                                              tests that have none or that took over twice theirs
//   bun run test:browser-times --runs <n>      take the median of that many runs
//   bun run test:browser-times --run <id>      take the times from that CI run; give it more than once
//                                              for the median of several
//   bun run test:browser-times --logs <folder>  keep each job's log in that folder, and read it from
//                                              there the next time
// It needs the GitHub CLI. `.dev/image-tests.md` says when to refresh the times.
// The default takes the last five passing runs of this repository's own branches that ran the
// browser job: pull requests' runs, main's scheduled runs, and main's runs of a tree that no pull
// request's run tested. On a branch those can still time only part of the suite: a test with no time
// counts as a minute. The output says how many tests have no time, so read that count before
// writing the times, and name the runs with `--run` when it is high. After a run of a
// branch, `--add` with that run's number records its new tests alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gh, ghAsync } from './lib/gh.ts';
import {
	listShardGroups,
	readShardWorkflow,
	type TimeSplitJob,
	timeSplitJobs,
} from './lib/shard-list.ts';
import {
	decodeShardTimes,
	encodeShardTimes,
	fileKey,
	type ListedTest,
	medianTimes,
	parseTestTimes,
	planJob,
	refreshShardTimes,
	SHARD_TIMES_FILE,
	type ShardTimes,
	shardSeconds,
	shardsOf,
	slowJobMinutes,
	splitByTime,
	timedGroups,
	timeKey,
} from './lib/shard-times.ts';

/** The count of CI runs whose median test times the tool takes, by default. */
const DEFAULT_RUNS = 5;
/** The count of the newest passing runs to search for runs with browser jobs. */
const SEARCH_RUNS = 50;

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : undefined;
};

const minutes = (seconds: number) => (seconds / 60).toFixed(1);

/** A job of a CI run, as the jobs listing of its newest attempt gives it. */
interface Job {
	databaseId: number;
	name: string;
	conclusion: string;
}

/**
 * The browser jobs of a CI run's newest attempt that ran. A skipped job is listed too, with no log.
 * The listing reads 50 jobs a page: GitHub answered every request of 100 a page with HTTP 502 for a
 * run of 137 jobs, where pages of 50 came back.
 */
function browserJobs(runId: string): Job[] {
	return gh(
		[
			'api',
			'--paginate',
			`repos/{owner}/{repo}/actions/runs/${runId}/jobs?per_page=50&filter=latest`,
			'--jq',
			'.jobs[] | {databaseId: .id, name, conclusion} | tojson',
		],
		root,
	)
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Job)
		.filter((job) => /^(?:shader-)?browser \(/.test(job.name) && job.conclusion !== 'skipped');
}

/**
 * The runs whose test times count, each with its browser jobs: the runs that --run names, or else
 * the newest passing runs that ran the browser job, on any branch of this repository. A
 * documentation-only pull request's run and main's run of a tested tree skip that job, so the search
 * passes over them, and it leaves out a fork's runs.
 */
function chooseRuns(): { id: string; jobs: Job[] }[] {
	const named = args.flatMap((arg, at) => (args[at - 1] === '--run' ? [arg] : []));
	if (named.length > 0)
		return named.map((id) => {
			const jobs = browserJobs(id);
			if (jobs.length === 0) throw new Error(`CI run ${id} has no browser jobs`);
			return { id, jobs };
		});
	const count = Number(option('--runs') ?? DEFAULT_RUNS);
	const listed = gh(
		[
			'api',
			`repos/{owner}/{repo}/actions/workflows/ci.yml/runs?status=success&per_page=${SEARCH_RUNS}`,
			'--jq',
			'.workflow_runs[] | select(.head_repository.id == .repository.id) | .id',
		],
		root,
	)
		.split('\n')
		.filter(Boolean);
	const chosen: { id: string; jobs: Job[] }[] = [];
	for (const id of listed) {
		if (chosen.length === count) break;
		const jobs = browserJobs(id);
		if (jobs.length > 0) chosen.push({ id, jobs });
	}
	if (chosen.length === 0)
		throw new Error(
			`none of the ${SEARCH_RUNS} newest passing CI runs ran the browser job; name runs with --run <id>`,
		);
	return chosen;
}

/** The most job logs that download at once: GitHub refuses a burst of a few hundred for a while. */
const DOWNLOADS = 8;
/** The folder that keeps each job's log, so a second model of the same runs downloads none. */
const logFolder = option('--logs');

/** A browser job's log, from the folder of kept logs or from GitHub. */
async function jobLog(job: Job): Promise<string> {
	const kept = logFolder && join(logFolder, `${job.databaseId}.log`);
	if (kept && existsSync(kept)) return readFileSync(kept, 'utf8');
	const address = `repos/{owner}/{repo}/actions/jobs/${job.databaseId}/logs`;
	// A log holds color codes, which newer versions of the GitHub CLI write only when asked, and which
	// older ones, without the flag, always write.
	const log = await ghAsync(['api', '--allow-escape-sequences', address], root).catch(
		(error: Error) => {
			if (!error.message.includes('unknown flag')) throw error;
			return ghAsync(['api', address], root);
		},
	);
	if (kept) {
		mkdirSync(logFolder, { recursive: true });
		writeFileSync(kept, log);
	}
	return log;
}

/** Runs the tasks with at most `limit` at once, and gives their results in order. */
async function inTurns<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
	const results = new Array<T>(tasks.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: limit }, async () => {
			while (next < tasks.length) {
				const at = next++;
				results[at] = await tasks[at]!();
			}
		}),
	);
	return results;
}

const runs = chooseRuns();
// Each test's time and each file's setup in each run, from the logs of the run's browser jobs.
const eachRun: ShardTimes[] = [];
for (const { jobs } of runs)
	eachRun.push(
		parseTestTimes(
			(
				await inTurns(
					jobs.map((job) => () => jobLog(job)),
					DOWNLOADS,
				)
			).join('\n'),
		),
	);
const times = medianTimes(eachRun);
console.log(
	`CI runs ${runs.map(({ id }) => id).join(', ')}: the median time of each of ${times.tests.size} tests and the setup of ${times.setup.size} files in their browser jobs.`,
);

const recorded = decodeShardTimes(readFileSync(join(root, SHARD_TIMES_FILE), 'utf8'));
const jobs = timeSplitJobs(readShardWorkflow(root)).map((job) => ({
	job,
	listed: listShardGroups(root, job),
}));
const tests = jobs.flatMap(({ listed }) => listed.flat());
const next = refreshShardTimes(
	times,
	recorded,
	new Set(tests.map((test) => timeKey(test.project, test.file, test.title))),
	new Set(tests.map((test) => fileKey(test.project, test.file))),
	args.includes('--add'),
);

/** Prints the shards that one set of times makes of a job, and how long they take at the runs' times. */
function show(label: string, job: TimeSplitJob, listed: ListedTest[][], by: ShardTimes): void {
	let plan: ReturnType<typeof planJob>;
	try {
		plan = planJob(job, listed, by);
	} catch (error) {
		// Stale times can ask for a split that no count of shards gives, which a refresh cures.
		console.log(`  ${label}: ${(error as Error).message}`);
		return;
	}
	const { shards, missing } = plan;
	const shardOf = splitByTime(timedGroups(listed, by.tests).groups, shards, by.setup);
	const known = timedGroups(listed, new Map([...by.tests, ...times.tests])).groups;
	const setup = new Map([...by.setup, ...times.setup]);
	const parts = shardsOf(known, shardOf, shards)
		.map((part) => shardSeconds(part, setup))
		.sort((a, b) => a - b);
	const slowest = parts.at(-1) ?? 0;
	console.log(
		`  ${label}: ${shards} shards, and ${missing} tests have no time. At the runs' median times the slowest shard holds ${minutes(slowest)} minutes of tests, the median ${minutes(parts[shards >> 1] ?? 0)} and the fastest ${minutes(parts[0] ?? 0)}. The slowest job takes ${slowJobMinutes(slowest).toFixed(1)} minutes on a slow machine.`,
	);
}
for (const { job, listed } of jobs) {
	console.log(`${job.name}: ${listed.flat().length} tests in ${listed.length} groups`);
	show(`split by ${SHARD_TIMES_FILE}`, job, listed, recorded);
	show('split by the refreshed times', job, listed, next);
}

if (args.includes('--write')) {
	writeFileSync(join(root, SHARD_TIMES_FILE), encodeShardTimes(next));
	console.log(
		`Wrote the times of ${next.tests.size} tests and the setup of ${next.setup.size} files to ${SHARD_TIMES_FILE}.`,
	);
}
