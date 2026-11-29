// The split of CI's browser shards by measured time. Each test's time, and each file's setup, come
// from the `list` output in the logs of CI's browser jobs, and the repository keeps them in
// `tests/shard-times.json`. A shard takes whole groups of tests, as Playwright keeps them on one
// worker (`shard-groups.ts`), and pays each file's setup once for the file's tests that it holds.
// The groups go longest first, each to the shard that ends soonest with it, so a new test adds its
// own time to the split and the shards stay even, where a split by count moves every boundary
// after it. The reporter `tests/lib/time-shards-reporter.ts` makes the split in every shard from the
// same tests and the same times, so every shard makes the same one, and `tools/shard-times.ts`
// models it from the times of chosen CI runs.
import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { ALONE_PROJECT_SUFFIX } from '../../tests/lib/alone.ts';
import type { ListedTest } from './shard-groups.ts';

export type { ListedTest } from './shard-groups.ts';

/** The file of the tests' times and the files' setup, in seconds, from the repository's root. */
export const SHARD_TIMES_FILE = 'tests/shard-times.json';

/** The line that starts each group in the output of `shard-groups-reporter.ts`. */
export const GROUP_LINE = '#group';

/** The tests that run one after another on one worker, and their times in seconds. */
export interface TestGroup {
	/** The time key of the group's first test, which orders groups of equal time. */
	key: string;
	project: string;
	file: string;
	seconds: number[];
}

/**
 * The tests' times, by time key, and the files' setup, by file key. A file's setup is the time
 * before its first test in a shard beyond that test's own duration: its `beforeAll` hook, its load
 * and the start of a worker of its own, which a shard pays once for all of the file's tests that it
 * holds.
 */
export interface ShardTimes {
	tests: Map<string, number>;
	setup: Map<string, number>;
	/** The tests whose time is set by hand, which win over their measured times. */
	pinned?: readonly PinnedTime[];
}

/**
 * A test's time set by hand, for a test whose measured median misleads the split, with the reason.
 * A refresh of the times keeps it.
 */
export interface PinnedTime {
	project: string;
	file: string;
	title: string;
	seconds: number;
	reason: string;
}

/** Seconds in each unit of the list reporter's durations. */
const UNIT_SECONDS: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600 };

/** A test result line of Playwright's list reporter, with or without the log's time stamp before it. */
const RESULT_LINE =
	/([✓✘-])\s+\d+ \[([^\]]+)\] › (?:image\/)?([^:\s]+):\d+:\d+ › (.*?)(?: \(retry #\d+\))?(?: \(([\d.]+)(ms|s|m|h)\))?$/;
/** A line of `playwright test --list`. */
const LIST_LINE = /^\s+\[([^\]]+)\] › ([^:\s]+):\d+:\d+ › (.*)$/;
/** The line with which Playwright starts a run's tests, with its count of workers. */
const RUNNING_LINE = /Running \d+ tests? using (\d+) workers?/;
/** The time stamp that GitHub puts before each line of a job's log. */
const STAMP = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s/;

/**
 * A project without the alone projects' suffix, so that a test keeps its time when it moves into or
 * out of the tests that run alone.
 */
const baseProject = (project: string) =>
	project.endsWith(ALONE_PROJECT_SUFFIX) ? project.slice(0, -ALONE_PROJECT_SUFFIX.length) : project;

/** The key of a test's time. */
export function timeKey(project: string, file: string, title: string): string {
	return `${baseProject(project)}\t${file}\t${title}`;
}

/** The key of a file's setup. */
export function fileKey(project: string, file: string): string {
	return `${baseProject(project)}\t${file}`;
}

/**
 * Each test's time and each file's setup in seconds, from the logs of a CI run's browser jobs. In a
 * run of one worker, as each browser shard is, the log's time stamps show what the shard spends
 * between results. The time before a file's first result, from the result before it or from the
 * run's start, less that test's own duration, is a sample of the file's setup, and the file's setup
 * is the median of its samples. Every other test takes the time since the result before it, which
 * holds what passes between tests. Elsewhere a test's time is its own duration, and a skipped test
 * takes none. A test that ran more than once keeps the time of its pass, or its last run if none
 * passed.
 */
export function parseTestTimes(log: string): ShardTimes {
	const tests = new Map<string, number>();
	const samples = new Map<string, number[]>();
	const passed = new Set<string>();
	/** The time stamp of the run's start or of the result before, in a run of one worker. */
	let since: number | undefined;
	/** The file of the result before, in the same run. */
	let lastFile: string | undefined;
	for (const raw of log.split('\n')) {
		const line = stripVTControlCharacters(raw).trimEnd();
		const stamp = STAMP.exec(line)?.[1];
		const at = stamp === undefined ? undefined : Date.parse(stamp);
		const running = RUNNING_LINE.exec(line);
		if (running) {
			since = running[1] === '1' ? at : undefined;
			lastFile = undefined;
			continue;
		}
		const match = RESULT_LINE.exec(line);
		if (!match) continue;
		const [, mark, project, file, title, value, unit] = match;
		const own = value ? Number(value) * UNIT_SECONDS[unit!]! : 0;
		const thisFile = fileKey(project!, file!);
		let seconds = own;
		if (since !== undefined && at !== undefined) {
			const between = (at - since) / 1000;
			if (thisFile === lastFile) seconds = between;
			else {
				const list = samples.get(thisFile) ?? [];
				list.push(Math.max(0, between - own));
				samples.set(thisFile, list);
			}
			since = at;
		}
		lastFile = thisFile;
		const key = timeKey(project!, file!, title!);
		if (passed.has(key)) continue;
		tests.set(key, seconds);
		if (mark === '✓') passed.add(key);
	}
	const setup = new Map([...samples].map(([key, list]) => [key, median(list)]));
	return { tests, setup };
}

/** Each value's median over several maps, of the maps that have it. */
function medianOf(maps: readonly ReadonlyMap<string, number>[]): Map<string, number> {
	const all = new Map<string, number[]>();
	for (const map of maps) {
		for (const [key, seconds] of map) {
			const list = all.get(key) ?? [];
			list.push(seconds);
			all.set(key, list);
		}
	}
	return new Map([...all].map(([key, list]) => [key, median(list)]));
}

/** Each test's median time and each file's median setup over several runs, of the runs that have it. */
export function medianTimes(runs: readonly ShardTimes[]): ShardTimes {
	return {
		tests: medianOf(runs.map(({ tests }) => tests)),
		setup: medianOf(runs.map(({ setup }) => setup)),
	};
}

/** The middle value, or the mean of the two middle values. */
function median(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The tests of `playwright test --list`, in its order. */
export function parseTestList(list: string): ListedTest[] {
	const tests: ListedTest[] = [];
	for (const line of list.split('\n')) {
		const match = LIST_LINE.exec(line.trimEnd());
		if (match) tests.push({ project: match[1]!, file: match[2]!, title: match[3]! });
	}
	return tests;
}

/**
 * The groups of `playwright test --list` with `shard-groups-reporter.ts`, in Playwright's order,
 * each with its tests in order.
 */
export function parseTestGroups(output: string): ListedTest[][] {
	const groups: ListedTest[][] = [];
	for (const line of output.split('\n')) {
		if (line.trimEnd() === GROUP_LINE) groups.push([]);
		else {
			const [test] = parseTestList(line);
			if (test) groups.at(-1)?.push(test);
		}
	}
	return groups.filter((group) => group.length > 0);
}

/**
 * The groups with each test's time. A test with no time takes the mean of its file's tests that have
 * one, or the median of all the times if none has.
 */
export function timedGroups(
	listed: readonly (readonly ListedTest[])[],
	times: ReadonlyMap<string, number>,
): { groups: TestGroup[]; missing: number } {
	const allMedian = median([...times.values()]);
	const fileTimes = new Map<string, number[]>();
	for (const test of listed.flat()) {
		const seconds = times.get(timeKey(test.project, test.file, test.title));
		if (seconds === undefined) continue;
		const list = fileTimes.get(test.file) ?? [];
		list.push(seconds);
		fileTimes.set(test.file, list);
	}
	let missing = 0;
	const groups = listed.map((tests): TestGroup => {
		const seconds = tests.map((test) => {
			const known = times.get(timeKey(test.project, test.file, test.title));
			if (known !== undefined) return known;
			missing++;
			const same = fileTimes.get(test.file);
			return same ? same.reduce((sum, value) => sum + value, 0) / same.length : allMedian;
		});
		const [first] = tests;
		return {
			key: timeKey(first!.project, first!.file, first!.title),
			project: first!.project,
			file: first!.file,
			seconds,
		};
	});
	return { groups, missing };
}

/** The time of a group's tests one after another. */
export const groupSeconds = (group: TestGroup) =>
	group.seconds.reduce((sum, value) => sum + value, 0);

/** A shard's time in seconds, with one worker: its groups' times and the setup of each file once. */
export function shardSeconds(
	groups: readonly TestGroup[],
	setup: ReadonlyMap<string, number>,
): number {
	const files = new Set(groups.map((group) => fileKey(group.project, group.file)));
	return (
		groups.reduce((sum, group) => sum + groupSeconds(group), 0) +
		[...files].reduce((sum, file) => sum + (setup.get(file) ?? 0), 0)
	);
}

/**
 * The least time that the split gives a test. The times file keeps whole seconds, and a skipped test
 * takes none, yet each costs its start: about a tenth of a second for a skipped test in CI's logs.
 * Without a floor, the groups of no time would all go to the one shard with the least time.
 */
export const LEAST_TEST_SECONDS = 1;

/**
 * The shard of each group, from 0, for shards of one worker. The groups go longest first, each with
 * its file's setup, to the shard that ends soonest with it: a shard that holds the file's tests
 * already pays no setup for it again, so the split keeps a file with a costly setup in few shards.
 * Each test takes at least the floor. Groups of equal time go in the order of their keys, and
 * shards that end at the same time take the lowest number first, so the split depends on the groups
 * and their times alone, not on the order in which they come.
 */
export function splitByTime(
	groups: readonly TestGroup[],
	shards: number,
	setup: ReadonlyMap<string, number> = new Map(),
): number[] {
	const order = groups
		.map((group, index) => {
			const file = fileKey(group.project, group.file);
			const seconds = group.seconds.reduce(
				(sum, value) => sum + Math.max(value, LEAST_TEST_SECONDS),
				0,
			);
			const start = setup.get(file) ?? 0;
			return { index, key: group.key, file, seconds, start };
		})
		.sort(
			(a, b) =>
				b.seconds + b.start - (a.seconds + a.start) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
		);
	const loads = new Array<number>(shards).fill(0);
	const files = Array.from({ length: shards }, () => new Set<string>());
	const shardOf = new Array<number>(groups.length);
	for (const { index, file, seconds, start } of order) {
		const end = (shard: number) => loads[shard]! + seconds + (files[shard]!.has(file) ? 0 : start);
		let soonest = 0;
		for (let shard = 1; shard < shards; shard++) if (end(shard) < end(soonest)) soonest = shard;
		loads[soonest] = end(soonest);
		files[soonest]!.add(file);
		shardOf[index] = soonest;
	}
	return shardOf;
}

/** The groups of each shard of a split, in their order. */
export function shardsOf(
	groups: readonly TestGroup[],
	shardOf: readonly number[],
	shards: number,
): TestGroup[][] {
	const parts: TestGroup[][] = Array.from({ length: shards }, () => []);
	groups.forEach((group, index) => {
		parts[shardOf[index]!]!.push(group);
	});
	return parts;
}

/** The times file's layout: each file's setup and each test's time, then the hand-set times. */
interface TimesFile {
	pinned?: PinnedTime[];
	setup: Record<string, Record<string, number>>;
	tests: Record<string, Record<string, Record<string, number>>>;
}

/**
 * The times file's text: each file's setup and each test's measured time in whole seconds, by
 * project, file and title, then the hand-set times, all in sorted order so that a refresh changes
 * only the lines of the times that moved. A setup under half a second is left out.
 */
export function encodeShardTimes(times: ShardTimes): string {
	const layout: TimesFile = { setup: {}, tests: {} };
	if (times.pinned?.length)
		layout.pinned = [...times.pinned].sort((a, b) => {
			const [x, y] = [timeKey(a.project, a.file, a.title), timeKey(b.project, b.file, b.title)];
			return x < y ? -1 : x > y ? 1 : 0;
		});
	for (const key of [...times.setup.keys()].sort()) {
		const seconds = Math.round(times.setup.get(key)!);
		if (seconds === 0) continue;
		const [project, file] = splitKey(key);
		layout.setup[project] ??= {};
		layout.setup[project][file] = seconds;
	}
	for (const key of [...times.tests.keys()].sort()) {
		const [project, file, title] = splitKey(key);
		layout.tests[project] ??= {};
		layout.tests[project][file] ??= {};
		layout.tests[project][file][title!] = Math.round(times.tests.get(key)!);
	}
	return `${JSON.stringify(layout, null, '\t')}\n`;
}

/** The tests' times, with the hand-set times in place of the measured ones, and the files' setup. */
export function decodeShardTimes(text: string): ShardTimes {
	const layout = JSON.parse(text) as TimesFile;
	const tests = new Map<string, number>();
	const setup = new Map<string, number>();
	for (const [project, files] of Object.entries(layout.setup))
		for (const [file, seconds] of Object.entries(files)) setup.set(fileKey(project, file), seconds);
	for (const [project, files] of Object.entries(layout.tests))
		for (const [file, titles] of Object.entries(files))
			for (const [title, seconds] of Object.entries(titles))
				tests.set(timeKey(project, file, title), seconds);
	const pinned = layout.pinned ?? [];
	return { tests: withPinned(tests, pinned), setup, pinned };
}

/** The tests' times with each hand-set time in place of the measured one. */
export function withPinned(
	tests: ReadonlyMap<string, number>,
	pinned: readonly PinnedTime[],
): Map<string, number> {
	const times = new Map(tests);
	for (const { project, file, title, seconds } of pinned)
		times.set(timeKey(project, file, title), seconds);
	return times;
}

/**
 * The times that a refresh writes: the measured times and setup of the tests and files that the jobs
 * select, and the hand-set times of the file as they stand.
 */
export function refreshShardTimes(
	measured: ShardTimes,
	recorded: ShardTimes,
	tests: ReadonlySet<string>,
	files: ReadonlySet<string>,
): ShardTimes {
	return {
		tests: new Map([...measured.tests].filter(([key]) => tests.has(key))),
		setup: new Map([...measured.setup].filter(([key]) => files.has(key))),
		pinned: recorded.pinned ?? [],
	};
}

/** A key's project, file and, for a time key, title. */
function splitKey(key: string): [string, string, string?] {
	const [project = '', file = '', ...title] = key.split('\t');
	return [project, file, title.length > 0 ? title.join('\t') : undefined];
}

/** What one shard of a job records of its split, for the check that every test ran once. */
export interface ShardRecord {
	job: string;
	shard: number;
	total: number;
	/** The count of tests that the job selects, over all its shards. */
	selected: number;
	/** The hash of the job's selected tests, which every shard of one split shares. */
	digest: string;
	/** The shard's time by the recorded times, in seconds. */
	seconds: number;
	/** The count of tests that the split gave the shard. */
	assigned: number;
	/** The time keys of the tests that the shard runs. */
	tests: string[];
	/** The time keys of every test that the job selects, which the first shard alone records. */
	selection?: string[];
}

/** The hash of a set of tests, by their time keys in any order. */
export function selectionDigest(keys: Iterable<string>): string {
	return createHash('sha256')
		.update([...keys].sort().join('\n'))
		.digest('hex');
}

/** At most this many tests are named under one problem. */
const NAMED = 10;

/**
 * Checks that each job's shards made one split of one selection, and that every test that the job
 * selects ran in exactly one shard. Returns a line on each job that passes, and the problems.
 */
export function checkShardRecords(
	records: readonly ShardRecord[],
	jobs: readonly string[],
): { lines: string[]; problems: string[] } {
	const lines: string[] = [];
	const problems: string[] = [];
	const name = (keys: readonly string[]) =>
		keys
			.slice(0, NAMED)
			.map((key) => `\n  ${key.replaceAll('\t', ' › ')}`)
			.join('') + (keys.length > NAMED ? `\n  and ${keys.length - NAMED} more` : '');
	for (const job of jobs) {
		const own = records.filter((record) => record.job === job);
		const [first] = own;
		if (!first) {
			problems.push(`${job}: no shard wrote its record`);
			continue;
		}
		const before = problems.length;
		if (first.selected === 0) problems.push(`${job}: the job selects no tests`);
		for (const field of ['total', 'selected', 'digest'] as const) {
			const values = new Set(own.map((record) => record[field]));
			if (values.size > 1)
				problems.push(
					`${job}: the shards disagree on ${field}: ${own.map((record) => `shard ${record.shard} ${record[field]}`).join(', ')}`,
				);
		}
		const shards = own.map((record) => record.shard).sort((a, b) => a - b);
		const absent = Array.from({ length: first.total }, (_, i) => i + 1).filter(
			(shard) => !shards.includes(shard),
		);
		if (absent.length > 0) problems.push(`${job}: no record from shard ${absent.join(', ')}`);
		const repeated = shards.filter((shard, i) => shards[i - 1] === shard);
		if (repeated.length > 0) problems.push(`${job}: two records from shard ${repeated.join(', ')}`);
		for (const record of own)
			if (record.tests.length !== record.assigned)
				problems.push(
					`${job}: shard ${record.shard} ran ${record.tests.length} tests where the split gave it ${record.assigned}`,
				);
		const shardOf = new Map<string, number>();
		const twice: string[] = [];
		for (const record of own)
			for (const key of record.tests) {
				if (shardOf.has(key)) twice.push(key);
				shardOf.set(key, record.shard);
			}
		if (twice.length > 0) problems.push(`${job}: tests in two shards:${name(twice)}`);
		const selection = own.find((record) => record.selection)?.selection;
		if (!selection) problems.push(`${job}: no shard recorded the selection`);
		else {
			if (selectionDigest(selection) !== first.digest)
				problems.push(`${job}: the recorded selection does not match its hash`);
			const chosen = new Set(selection);
			const unrun = selection.filter((key) => !shardOf.has(key));
			if (unrun.length > 0) problems.push(`${job}: tests that ran in no shard:${name(unrun)}`);
			const unselected = [...shardOf.keys()].filter((key) => !chosen.has(key));
			if (unselected.length > 0)
				problems.push(`${job}: tests that the job does not select:${name(unselected)}`);
		}
		if (problems.length > before) continue;
		const minutes = own.map((record) => record.seconds / 60).sort((a, b) => a - b);
		lines.push(
			`${job}: ${own.length} shards ran ${shardOf.size} tests, each in one shard, of the ${first.selected} that the job selects; by the recorded times the slowest shard takes ${minutes.at(-1)!.toFixed(1)} minutes and the median ${minutes[minutes.length >> 1]!.toFixed(1)}`,
		);
	}
	return { lines, problems };
}
