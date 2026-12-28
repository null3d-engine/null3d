import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FullConfig, Suite, TestResult, TestRun } from '@playwright/test/reporter';
import {
	checkShardRecords,
	encodeShardTimes,
	type ShardRecord,
} from '../../tools/lib/shard-times.ts';
import TimeShardsReporter, { TIME_SHARDS_ENV } from './time-shards-reporter.ts';

/** A fake of the fields of Playwright's suites and tests that the reporter reads. */
interface FakeSuite {
	title: string;
	suites: FakeSuite[];
	tests: FakeTest[];
	parent?: FakeSuite;
	_parallelMode: string;
	project(): { dependencies: string[] } | undefined;
	allTests(): FakeTest[];
}
interface FakeTest {
	parent: FakeSuite;
	location: { file: string; line: number; column: number };
	titlePath(): string[];
	_workerHash: string;
	_requireFile: string;
}

const ROOT_DIR = '/repo/tests/image';

function fakeSuite(title: string, mode: string, dependencies: string[] = []): FakeSuite {
	const suite: FakeSuite = {
		title,
		suites: [],
		tests: [],
		_parallelMode: mode,
		project: () => ({ dependencies }),
		allTests: () => [...suite.tests, ...suite.suites.flatMap((inner) => inner.allTests())],
	};
	return suite;
}

/** A project with one file per entry, each of the given mode and test titles. */
function fakeProject(
	files: Record<string, { mode: string; titles: string[] }>,
	dependencies?: string[],
) {
	const project = fakeSuite('p', 'none', dependencies);
	for (const [file, { mode, titles }] of Object.entries(files)) {
		const suite = fakeSuite(file, mode);
		suite.parent = project;
		project.suites.push(suite);
		for (const title of titles)
			suite.tests.push({
				parent: suite,
				location: { file: join(ROOT_DIR, file), line: 1, column: 1 },
				titlePath: () => ['', 'p', file, title],
				_workerHash: 'worker',
				_requireFile: join(ROOT_DIR, file),
			});
	}
	return { suites: [project], allTests: () => project.allTests() };
}

const FILES = {
	'long.spec.ts': { mode: 'default', titles: ['one', 'two'] },
	'wide.spec.ts': { mode: 'parallel', titles: ['a', 'b', 'c', 'd'] },
	'short.spec.ts': { mode: 'default', titles: ['x'] },
	'new.spec.ts': { mode: 'default', titles: ['fresh'] },
};
const TIMES = new Map([
	['p\tlong.spec.ts\tone', 300],
	['p\tlong.spec.ts\ttwo', 200],
	['p\twide.spec.ts\ta', 100],
	['p\twide.spec.ts\tb', 100],
	['p\twide.spec.ts\tc', 100],
	['p\twide.spec.ts\td', 100],
	['p\tshort.spec.ts\tx', 10],
]);

const folder = mkdtempSync(join(tmpdir(), 'time-shards-'));
const timesFile = join(folder, 'times.json');
writeFileSync(timesFile, encodeShardTimes({ tests: TIMES, setup: new Map() }));
afterEach(() => {
	delete process.env[TIME_SHARDS_ENV];
});

/** Runs one shard of the fake suite through the reporter, and gives the titles that it keeps. */
async function runShard(
	current: number,
	total: number,
	recordsDir: string,
	files: typeof FILES = FILES,
): Promise<{ kept: string[]; skipped: boolean }> {
	const suite = fakeProject(files);
	const excluded = new Set<FakeTest>();
	let skipped = false;
	const testRun = {
		skipSharding: () => {
			skipped = true;
		},
		exclude: (test: FakeTest) => {
			excluded.add(test);
		},
	} as unknown as TestRun;
	const config = { rootDir: ROOT_DIR, shard: { current, total } } as unknown as FullConfig;
	const reporter = new TimeShardsReporter({ timesFile, recordsDir });
	await reporter.preprocess({ config, suite: suite as unknown as Suite, testRun });
	const left = {
		allTests: () => suite.allTests().filter((test) => !excluded.has(test)),
	} as unknown as Suite;
	reporter.onBegin(config, left);
	for (const test of left.allTests()) reporter.onTestEnd(test, { duration: 1500 } as TestResult);
	reporter.onEnd();
	return {
		kept: (left.allTests() as unknown as FakeTest[]).map((test) => test.titlePath().join('/')),
		skipped,
	};
}

describe('the split by time', () => {
	it("leaves Playwright's own split alone when no job is named", async () => {
		const records = mkdtempSync(join(folder, 'records-'));
		const { kept, skipped } = await runShard(1, 2, records);
		expect(skipped).toBe(false);
		expect(kept).toHaveLength(8);
		expect(readdirSync(records)).toEqual([]);
	});

	it('gives every test to exactly one shard, keeps a file that runs in order whole, and records it', async () => {
		process.env[TIME_SHARDS_ENV] = 'browser';
		const records = mkdtempSync(join(folder, 'records-'));
		const shards = await Promise.all([1, 2, 3].map((shard) => runShard(shard, 3, records)));
		expect(shards.every(({ skipped }) => skipped)).toBe(true);
		const all = shards.flatMap(({ kept }) => kept);
		expect(all.sort()).toEqual(
			fakeProject(FILES)
				.allTests()
				.map((test) => test.titlePath().join('/'))
				.sort(),
		);
		// The ordered file takes 500 s and a shard of its own. The new file's test has no time, so it
		// counts as 60 s, after the groups of 100 s, and the 10 s test goes last, to the shard with the
		// least time.
		expect(shards.map(({ kept }) => kept)).toEqual([
			['/p/long.spec.ts/one', '/p/long.spec.ts/two'],
			['/p/wide.spec.ts/a', '/p/wide.spec.ts/c', '/p/new.spec.ts/fresh'],
			['/p/wide.spec.ts/b', '/p/wide.spec.ts/d', '/p/short.spec.ts/x'],
		]);
		const parsed = readdirSync(records).map(
			(name) => JSON.parse(readFileSync(join(records, name), 'utf8')) as ShardRecord,
		);
		const { problems, lines } = checkShardRecords(parsed, ['browser']);
		expect(problems).toEqual([]);
		expect(lines[0]).toStartWith('browser: 3 shards ran 8 tests, each in one shard, of the 8');
		// The record also holds the seconds that each of the shard's tests took.
		for (const { tests, took } of parsed)
			expect(took).toEqual(Object.fromEntries(tests.map((key) => [key, 1.5])));
	});

	it('names the tests of its shard that have no recorded time, before they run', async () => {
		process.env[TIME_SHARDS_ENV] = 'browser';
		const log = spyOn(console, 'log').mockImplementation(() => {});
		try {
			await runShard(1, 3, mkdtempSync(join(folder, 'records-')));
			expect(log.mock.calls.flat().join('\n')).not.toContain('no recorded time');
			await runShard(2, 3, mkdtempSync(join(folder, 'records-')));
			expect(log.mock.calls.flat().join('\n')).toContain(
				'1 of them have no recorded time and count as 60 s each:\n  p › new.spec.ts › fresh',
			);
		} finally {
			log.mockRestore();
		}
	});

	it('refuses projects with dependencies, whose setup every shard would need', async () => {
		process.env[TIME_SHARDS_ENV] = 'browser';
		const reporter = new TimeShardsReporter({ timesFile, recordsDir: folder });
		const suite = fakeProject(FILES, ['setup']) as unknown as Suite;
		const config = { rootDir: ROOT_DIR, shard: { current: 1, total: 2 } } as unknown as FullConfig;
		const testRun = { skipSharding: () => {}, exclude: () => {} } as unknown as TestRun;
		await expect(reporter.preprocess({ config, suite, testRun })).rejects.toThrow(
			'project dependencies',
		);
	});
});

process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
