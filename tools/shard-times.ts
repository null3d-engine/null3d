// Refreshes the test times that split CI's browser job and its job of heavy tests into shards, and
// models the split that they make:
//   bun run test:browser-times                 take each test's median time in the last CI runs on
//                                              main that passed and ran the browser job, and print
//                                              each job's modelled shards
//   bun run test:browser-times --write         also write those times to tests/shard-times.json; its
//                                              hand-set times stay, and win over the measured ones
//   bun run test:browser-times --runs <n>      take the median of that many runs
//   bun run test:browser-times --run <id>      take the times from that CI run; give it more than once
//                                              for the median of several
//   bun run test:browser-times --shards <n>    model that many shards of the browser job
//   bun run test:browser-times --heavy-shards <n>  model that many shards of the heavy tests
//   bun run test:browser-times --logs <folder>  keep each job's log in that folder, and read it from
//                                              there the next time
// It needs the GitHub CLI. `.dev/image-tests.md` says when to refresh the times.
// The default takes main's last five passing runs, and on a branch those can be old enough to time
// only part of the suite: a test with no time takes its file's mean. The output says how many tests
// have no time, so read that count before writing the times, and name the runs with `--run` when it
// is high.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALONE_TAG } from '../tests/lib/alone.ts';
import { PRODUCTION_PAGES_SWITCH } from '../tests/lib/server.ts';
import { gh, ghAsync } from './lib/gh.ts';
import { SHARD_TOTAL_ENV } from './lib/shard-groups-reporter.ts';
import {
	decodeShardTimes,
	encodeShardTimes,
	fileKey,
	groupSeconds,
	medianTimes,
	parseTestGroups,
	parseTestTimes,
	refreshShardTimes,
	SHARD_TIMES_FILE,
	type ShardTimes,
	shardSeconds,
	shardsOf,
	splitByTime,
	type TestGroup,
	timedGroups,
	timeKey,
	withPinned,
} from './lib/shard-times.ts';
import { playwrightNodeOptions } from './lib/source-condition.ts';

/** The workflow whose browser jobs the times split. */
const WORKFLOW = '.github/workflows/ci.yml';
/** The count of CI runs whose median test times the tool takes, by default. */
const DEFAULT_RUNS = 5;
/** The count of main's newest passing runs to search for runs with browser jobs. */
const SEARCH_RUNS = 50;
/** The workers that a job's command asks for. */
const WORKERS = /--workers=(\d+)/;

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name: string) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : undefined;
};

/** The parts of the workflow that the tool reads. */
interface Workflow {
	env: Record<string, string>;
	jobs: Record<
		string,
		{
			env?: Record<string, string>;
			strategy?: { matrix?: { shard?: number[] } };
			steps?: { run?: string }[];
		}
	>;
}

function run(
	command: string[],
	options: { cwd?: string; env?: Record<string, string> } = {},
): string {
	const result = Bun.spawnSync(command, {
		cwd: options.cwd ?? root,
		env: { ...process.env, ...options.env },
		stdout: 'pipe',
		stderr: 'pipe',
	});
	if (result.exitCode !== 0) {
		throw new Error(`${command.join(' ')} failed:\n${result.stderr.toString()}`);
	}
	return result.stdout.toString();
}

const minutes = (seconds: number) => (seconds / 60).toFixed(1);

const workflow = Bun.YAML.parse(readFileSync(join(root, WORKFLOW), 'utf8')) as Workflow;
const cityPattern = workflow.jobs.browser?.env?.CITY_TESTS;
if (!cityPattern) throw new Error(`${WORKFLOW} has no CITY_TESTS in the browser job`);
const heavyPattern = workflow.env.HEAVY_TESTS;
if (!heavyPattern) throw new Error(`${WORKFLOW} has no HEAVY_TESTS`);

/** A job's count of shards, from its matrix. The model holds shards of one worker, as the jobs ask. */
function shardCount(name: string): number {
	const job = workflow.jobs[name];
	const shards = job?.strategy?.matrix?.shard?.length;
	const command = job?.steps?.find((step) => step.run?.includes('bun run test:browser'))?.run;
	if (!shards) throw new Error(`${WORKFLOW} has no shard matrix in ${name}`);
	if (WORKERS.exec(command ?? '')?.[1] !== '1')
		throw new Error(`the model holds shards of one worker, and ${name} does not run --workers=1`);
	return shards;
}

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
		.filter((job) => job.name.startsWith('browser (') && job.conclusion !== 'skipped');
}

/**
 * The runs whose test times count, each with its browser jobs: the runs that --run names, or else
 * main's newest passing runs that ran the browser job. Main's runs from before D-99 kept only
 * caches and ran no browser job, so the search skips them.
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
			'run',
			'list',
			'--workflow',
			'ci.yml',
			'--branch',
			'main',
			'--status',
			'success',
			'--limit',
			String(SEARCH_RUNS),
			'--json',
			'databaseId',
			'--jq',
			'.[].databaseId',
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
			`none of main's ${SEARCH_RUNS} newest passing CI runs ran the browser job; name runs with --run <id>`,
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
	const log = await ghAsync(
		['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${job.databaseId}/logs`],
		root,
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

// The tests that each job's shards run, in Playwright's groups, as CI selects them: without the
// production build, which a job of its own runs. The browser job's shards leave out the tests that
// run alone, the heavy tests and S6's, which have jobs of their own.
const listEnv = {
	CI: '1',
	[PRODUCTION_PAGES_SWITCH]: 'skip',
	NODE_OPTIONS: playwrightNodeOptions(),
};
const listGroups = (filter: string[], shards: number) =>
	parseTestGroups(
		run(
			[
				'bunx',
				'playwright',
				'test',
				'--list',
				'--reporter',
				join(root, 'tools/lib/shard-groups-reporter.ts'),
				...filter,
			],
			{ cwd: join(root, 'tests'), env: { ...listEnv, [SHARD_TOTAL_ENV]: String(shards) } },
		),
	);

const recorded = decodeShardTimes(readFileSync(join(root, SHARD_TIMES_FILE), 'utf8'));
const jobs = [
	{
		name: 'browser',
		shards: shardCount('browser'),
		filter: ['--grep-invert', `${ALONE_TAG}|${cityPattern}|${heavyPattern}`],
		option: '--shards',
	},
	{
		name: 'browser-heavy',
		shards: shardCount('browser-heavy'),
		filter: ['--grep', heavyPattern, '--grep-invert', ALONE_TAG],
		option: '--heavy-shards',
	},
];
/** A file's setup at the median times, which a run that did not start the file takes. */
const withMedianSetup = (setup: ReadonlyMap<string, number>) => new Map([...times.setup, ...setup]);
/** The files whose setup takes at least this long are named with the count of shards that hold them. */
const NAMED_SETUP_SECONDS = 10;
const selected = new Set<string>();
const selectedFiles = new Set<string>();
for (const job of jobs) {
	const shards = Number(option(job.option) ?? job.shards);
	const listed = listGroups(job.filter, shards);
	for (const test of listed.flat()) {
		selected.add(timeKey(test.project, test.file, test.title));
		selectedFiles.add(fileKey(test.project, test.file));
	}
	const median = timedGroups(listed, times.tests);
	const runGroups = eachRun.map((one) => timedGroups(listed, one.tests).groups);
	console.log(
		`\n${job.name}: ${listed.flat().length} tests in ${listed.length} groups, ${shards} shards of 1 worker; ${median.missing} tests have no time in the runs and take their file's mean.`,
	);
	const longest = median.groups.reduce((a, b) => (groupSeconds(b) > groupSeconds(a) ? b : a));
	console.log(
		`  longest group: ${longest.file}, ${longest.seconds.length} tests, ${minutes(groupSeconds(longest) + (times.setup.get(fileKey(longest.project, longest.file)) ?? 0))} minutes with its setup`,
	);
	/**
	 * Prints the shards of the split that one set of times makes, at the median times and at each
	 * run's, and the shards that hold each file of a costly setup.
	 */
	const show = (label: string, by: ShardTimes) => {
		const shardOf = splitByTime(timedGroups(listed, by.tests).groups, shards, by.setup);
		const modelled = (groups: readonly TestGroup[], setup: ReadonlyMap<string, number>) =>
			shardsOf(groups, shardOf, shards)
				.map((part) => shardSeconds(part, setup))
				.sort((a, b) => a - b);
		const atMedian = modelled(median.groups, times.setup);
		const slowest = runGroups.map(
			(groups, i) => modelled(groups, withMedianSetup(eachRun[i]!.setup)).at(-1)!,
		);
		console.log(
			`  ${label}: slowest shard ${minutes(atMedian.at(-1)!)} minutes, median ${minutes(atMedian[shards >> 1]!)}, fastest ${minutes(atMedian[0]!)} at the median times; slowest in each run ${slowest.map(minutes).join(' ')}`,
		);
		const holders = new Map<string, Set<number>>();
		median.groups.forEach((group, index) => {
			const file = fileKey(group.project, group.file);
			if ((times.setup.get(file) ?? 0) < NAMED_SETUP_SECONDS) return;
			const set = holders.get(file) ?? new Set<number>();
			set.add(shardOf[index]!);
			holders.set(file, set);
		});
		for (const [file, set] of holders)
			console.log(
				`    ${file.split('\t')[1]}: setup ${Math.round(times.setup.get(file)!)} s, in ${set.size} shards`,
			);
	};
	show(`split by ${SHARD_TIMES_FILE}`, recorded);
	// A refresh keeps the file's hand-set times, so the new split takes them too.
	show('split by these runs', {
		...times,
		tests: withPinned(times.tests, recorded.pinned ?? []),
	});
}

/** The hand-set times, with a note on any whose test no job selects any more. */
for (const { project, file, title, seconds, reason } of recorded.pinned ?? [])
	console.log(
		`\nHand-set time: ${project} › ${file} › ${title}, ${seconds} s${selected.has(timeKey(project, file, title)) ? '' : ', which no job selects any more'}: ${reason}`,
	);

if (args.includes('--write')) {
	const kept = refreshShardTimes(times, recorded, selected, selectedFiles);
	writeFileSync(join(root, SHARD_TIMES_FILE), encodeShardTimes(kept));
	console.log(
		`\nWrote the times of ${kept.tests.size} tests and the setup of ${kept.setup.size} files to ${SHARD_TIMES_FILE}, and kept its ${kept.pinned?.length ?? 0} hand-set times.`,
	);
}
