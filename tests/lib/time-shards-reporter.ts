// Splits a sharded run's tests between its shards by their recorded times, in place of Playwright's
// split by count, when `NULL3D_TIME_SHARDS` names the CI job. Playwright gives a reporter the run's
// whole selection before it shards, after `--grep` and the projects' filters, so every shard of a job
// makes the split from the same tests, with the same times from `tests/shard-times.json`, and takes
// its own part (`tools/lib/shard-times.ts`). Each shard writes a record of the tests that it runs, and
// of the time that each took, to `test-results/shard-tests/`. A CI job checks that every selected test
// ran in exactly one shard, and that the recorded times still hold (`tools/check-shards.ts`).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type {
	FullConfig,
	Reporter,
	Suite,
	TestCase,
	TestResult,
	TestRun,
} from '@playwright/test/reporter';
import { type Suite as GroupSuite, groupsOf, listedTest } from '../../tools/lib/shard-groups.ts';
import {
	decodeShardTimes,
	SHARD_TIMES_FILE,
	type ShardRecord,
	selectionDigest,
	shardSeconds,
	shardsOf,
	splitByTime,
	timedGroups,
	timeKey,
	UNRECORDED_SECONDS,
} from '../../tools/lib/shard-times.ts';

/** The variable that names the CI job whose shards split by time, and so turns the split on. */
export const TIME_SHARDS_ENV = 'NULL3D_TIME_SHARDS';

const ROOT = join(import.meta.dirname, '../..');
/** The folder of the shards' records, from the repository's root, which CI uploads. */
export const SHARD_RECORDS_DIR = 'test-results/shard-tests';

/** A test's time key, as the times file and the records name it. */
const keyOf = (config: FullConfig, test: TestCase) => {
	const { project, file, title } = listedTest(config.rootDir, test);
	return timeKey(project, file, title);
};

/** Where the reporter reads the times and writes its record; a unit test names folders of its own. */
export interface TimeShardsOptions {
	timesFile?: string;
	recordsDir?: string;
}

export default class TimeShardsReporter implements Reporter {
	private readonly timesFile: string;
	private readonly recordsDir: string;
	/** The record of this shard, which the run's start completes with the tests that it runs. */
	private record?: Omit<ShardRecord, 'tests'> & { tests?: string[] };
	private config?: FullConfig;
	/** The seconds that each test took, by its time key. */
	private readonly took: Record<string, number> = {};

	constructor(options: TimeShardsOptions = {}) {
		this.timesFile = options.timesFile ?? join(ROOT, SHARD_TIMES_FILE);
		this.recordsDir = options.recordsDir ?? join(ROOT, SHARD_RECORDS_DIR);
	}

	printsToStdio(): boolean {
		return false;
	}

	async preprocess({
		config,
		suite,
		testRun,
	}: {
		config: FullConfig;
		suite: Suite;
		testRun: TestRun;
	}): Promise<void> {
		const job = process.env[TIME_SHARDS_ENV];
		if (!job || !config.shard) return;
		const { current, total } = config.shard;
		// A setup project runs whole in every shard, and the split would have to keep each test with
		// the setup that it needs; no project of these tests has one, so the split refuses them.
		const needy = suite.suites.filter((project) => project.project()?.dependencies.length);
		if (needy.length > 0)
			throw new Error(
				`The split by time does not handle project dependencies, which ${needy.map(({ title }) => title).join(', ')} name`,
			);
		testRun.skipSharding();
		const tests = suite.suites.flatMap((project) =>
			groupsOf(project as unknown as GroupSuite),
		) as unknown as TestCase[][];
		const times = decodeShardTimes(readFileSync(this.timesFile, 'utf8'));
		const { groups } = timedGroups(
			tests.map((group) => group.map((test) => listedTest(config.rootDir, test))),
			times.tests,
		);
		const shardOf = splitByTime(groups, total, times.setup);
		tests.forEach((group, index) => {
			if (shardOf[index] !== current - 1) for (const test of group) testRun.exclude(test);
		});
		const parts = shardsOf(groups, shardOf, total);
		const own = parts[current - 1]!;
		const seconds = shardSeconds(own, times.setup);
		const assigned = own.reduce((sum, group) => sum + group.seconds.length, 0);
		const minutes = parts.map((part) => shardSeconds(part, times.setup) / 60).sort((a, b) => a - b);
		const selection = tests.flat().map((test) => keyOf(config, test));
		console.log(
			`Split by time: shard ${current} of ${total} holds ${assigned} of the ${selection.length} tests, ${(seconds / 60).toFixed(1)} minutes by ${relative(ROOT, this.timesFile)}; the slowest shard takes ${minutes.at(-1)!.toFixed(1)} and the median ${minutes[total >> 1]!.toFixed(1)}.`,
		);
		// A test with no time can hold the shard past its limit, and a shard that its limit stops hands on
		// no record, so its log names these tests before the first one runs.
		const untimed = tests
			.flatMap((group, index) => (shardOf[index] === current - 1 ? group : []))
			.map((test) => keyOf(config, test))
			.filter((key) => !times.tests.has(key));
		if (untimed.length > 0)
			console.log(
				`${untimed.length} of them have no recorded time and count as ${UNRECORDED_SECONDS} s each:${untimed.map((key) => `\n  ${key.replaceAll('\t', ' › ')}`).join('')}`,
			);
		this.record = {
			job,
			shard: current,
			total,
			selected: selection.length,
			digest: selectionDigest(selection),
			seconds,
			assigned,
			...(current === 1 ? { selection } : {}),
		};
	}

	onBegin(config: FullConfig, suite: Suite): void {
		if (!this.record) return;
		this.config = config;
		this.record.tests = suite.allTests().map((test) => keyOf(config, test));
		this.write();
	}

	onTestEnd(test: TestCase, result: TestResult): void {
		if (this.config) this.took[keyOf(this.config, test)] = result.duration / 1000;
	}

	/** Writes the record again with the tests' times. A run that stops early leaves the first one. */
	onEnd(): void {
		if (!this.record) return;
		this.record.took = this.took;
		this.write();
	}

	private write(): void {
		const { record } = this;
		if (!record) return;
		mkdirSync(this.recordsDir, { recursive: true });
		writeFileSync(
			join(this.recordsDir, `${record.job}-${record.shard}.json`),
			`${JSON.stringify(record)}\n`,
		);
	}
}
