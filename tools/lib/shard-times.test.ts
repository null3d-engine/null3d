import { describe, expect, it } from 'bun:test';
import { groupsOf, type Suite, type TestCase } from './shard-groups';
import {
	checkShardRecords,
	decodeShardTimes,
	encodeShardTimes,
	type ListedTest,
	medianTimes,
	parseTestGroups,
	parseTestList,
	parseTestTimes,
	refreshShardTimes,
	type ShardRecord,
	selectionDigest,
	shardSeconds,
	shardsOf,
	splitByTime,
	type TestGroup,
	timedGroups,
} from './shard-times';

const key = (project: string, file: string, title: string) => `${project}\t${file}\t${title}`;
const test = (project: string, file: string, title: string): ListedTest => ({
	project,
	file,
	title,
});
const group = (file: string, ...seconds: number[]): TestGroup => ({
	key: key('p', file, '1'),
	project: 'p',
	file,
	seconds,
});

describe('parseTestTimes', () => {
	it('reads the list reporter lines of a job log, in every unit', () => {
		const times = parseTestTimes(
			[
				'2026-10-05T22:50:21.4Z   ✓    1 [chromium-swiftshader] › image/a.spec.ts:9:1 › one (1.7s)',
				'2026-10-05T22:50:22.4Z   ✓    2 [chromium-swiftshader] › image/a.spec.ts:12:1 › two (850ms)',
				'2026-10-05T22:50:23.4Z   ✓    3 [production build] › image/b.spec.ts:4:3 › three, on webgpu (2.4m)',
				'2026-10-05T22:50:24.4Z   -    4 [chromium-swiftshader] › image/b.spec.ts:20:1 › skipped',
				'Total: 4 tests',
			].join('\n'),
		);
		expect(times.tests.get(key('chromium-swiftshader', 'a.spec.ts', 'one'))).toBe(1.7);
		expect(times.tests.get(key('chromium-swiftshader', 'a.spec.ts', 'two'))).toBeCloseTo(0.85);
		expect(times.tests.get(key('production build', 'b.spec.ts', 'three, on webgpu'))).toBe(144);
		expect(times.tests.get(key('chromium-swiftshader', 'b.spec.ts', 'skipped'))).toBe(0);
		expect(times.tests.size).toBe(4);
	});

	it("keeps a retried test's passing time, and reads lines with terminal colors", () => {
		const times = parseTestTimes(
			[
				'  ✘   5 [p] › image/a.spec.ts:9:1 › flaky (30.0s)',
				'  \u001b[32m✓\u001b[39m   6 [p] › image/a.spec.ts:9:1 › flaky (retry #1) (2.0s)',
				'  ✘   7 [p] › image/a.spec.ts:9:1 › flaky (retry #2) (9.0s)',
			].join('\n'),
		);
		expect(times.tests.get(key('p', 'a.spec.ts', 'flaky'))).toBe(2);
	});

	it("splits a one-worker run's time between each file's setup and its tests", () => {
		const times = parseTestTimes(
			[
				'2026-11-29T09:15:39.000Z Running 3 tests using 1 worker, shard 9 of 52',
				'2026-11-29T09:19:51.000Z   ✓   1 [p] › image/a.spec.ts:9:1 › first, after a hook (2.5s)',
				'2026-11-29T09:20:01.500Z   ✓   2 [p] › image/a.spec.ts:12:1 › second (10.2s)',
				'2026-11-29T09:20:01.600Z   -   3 [p] › image/b.spec.ts:4:1 › skipped',
				'2026-11-29T09:30:00.000Z Running 1 test using 2 workers',
				'2026-11-29T09:31:00.000Z   ✓   1 [p] › image/c.spec.ts:4:1 › beside another (4.0s)',
			].join('\n'),
		);
		// The 252 s before the file's first result hold its hook, apart from the test's own 2.5 s.
		expect(times.setup.get('p\ta.spec.ts')).toBe(249.5);
		expect(times.tests.get(key('p', 'a.spec.ts', 'first, after a hook'))).toBe(2.5);
		// A later test of the file takes the time since the result before it.
		expect(times.tests.get(key('p', 'a.spec.ts', 'second'))).toBe(10.5);
		expect(times.setup.get('p\tb.spec.ts')).toBeCloseTo(0.1);
		expect(times.tests.get(key('p', 'b.spec.ts', 'skipped'))).toBe(0);
		// With more workers, the results interleave, so a test keeps its own duration and its file
		// gets no setup.
		expect(times.tests.get(key('p', 'c.spec.ts', 'beside another'))).toBe(4);
		expect(times.setup.has('p\tc.spec.ts')).toBe(false);
	});

	it("takes a file's setup as the median of its starts in the run", () => {
		const shard = (start: string, seconds: number) => [
			`${start} Running 1 test using 1 worker`,
			`2026-11-29T09:20:${String(seconds).padStart(2, '0')}.000Z   ✓   1 [p] › image/s.spec.ts:1:1 › part ${seconds} (1.0s)`,
		];
		const times = parseTestTimes(
			[
				...shard('2026-11-29T09:20:00.000Z', 21),
				...shard('2026-11-29T09:20:00.000Z', 31),
				...shard('2026-11-29T09:20:00.000Z', 41),
			].join('\n'),
		);
		expect(times.setup.get('p\ts.spec.ts')).toBe(30);
	});

	it('gives a test of an alone project the key of its main project', () => {
		const times = parseTestTimes('  ✓   1 [p, alone] › image/a.spec.ts:9:1 › pace (3.0s)');
		expect(times.tests.get(key('p', 'a.spec.ts', 'pace'))).toBe(3);
	});
});

describe('medianTimes', () => {
	it("takes each test's and each file's median over the runs that have it", () => {
		const run = (tests: [string, number][], setup: [string, number][] = []) => ({
			tests: new Map(tests),
			setup: new Map(setup),
		});
		const medians = medianTimes([
			run(
				[
					['a', 1],
					['b', 4],
				],
				[['f', 20]],
			),
			run([['a', 3]]),
			run(
				[
					['a', 10],
					['b', 6],
				],
				[['f', 30]],
			),
		]);
		expect(medians.tests.get('a')).toBe(3);
		expect(medians.tests.get('b')).toBe(5);
		expect(medians.setup.get('f')).toBe(25);
	});
});

describe('parseTestList', () => {
	it("reads the tests of Playwright's list in order", () => {
		const tests = parseTestList(
			[
				'Listing tests:',
				'  [chromium-swiftshader] › a.spec.ts:9:1 › one',
				'  [production build, alone] › engine.spec.ts:319:3 › the engine runs pipelined on webgpu',
				'Total: 2 tests in 2 files',
			].join('\n'),
		);
		expect(tests).toEqual([
			test('chromium-swiftshader', 'a.spec.ts', 'one'),
			test('production build, alone', 'engine.spec.ts', 'the engine runs pipelined on webgpu'),
		]);
	});
});

describe('parseTestGroups', () => {
	it("reads the reporter's groups in order, each with its tests", () => {
		const groups = parseTestGroups(
			[
				'#group',
				'  [p] › a.spec.ts:9:1 › one',
				'  [p] › a.spec.ts:12:1 › two',
				'#group',
				'#group',
				'  [p] › images.spec.ts:78:3 › canvas-texture on webgpu',
			].join('\n'),
		);
		expect(groups).toEqual([
			[test('p', 'a.spec.ts', 'one'), test('p', 'a.spec.ts', 'two')],
			[test('p', 'images.spec.ts', 'canvas-texture on webgpu')],
		]);
	});
});

describe('timedGroups', () => {
	it("keeps the groups and their order, with each test's time", () => {
		const listed = [
			[test('q', 'b.spec.ts', '1')],
			[test('p', 'a.spec.ts', '1'), test('p', 'a.spec.ts', '2')],
		];
		const times = new Map([
			[key('p', 'a.spec.ts', '1'), 1],
			[key('p', 'a.spec.ts', '2'), 2],
			[key('q', 'b.spec.ts', '1'), 3],
		]);
		const { groups, missing } = timedGroups(listed, times);
		expect(groups.map((g) => [g.key, g.project, g.file, g.seconds])).toEqual([
			[key('q', 'b.spec.ts', '1'), 'q', 'b.spec.ts', [3]],
			[key('p', 'a.spec.ts', '1'), 'p', 'a.spec.ts', [1, 2]],
		]);
		expect(missing).toBe(0);
	});

	it("gives a test with no time its file's mean, or the median of all", () => {
		const times = new Map([
			[key('p', 'a.spec.ts', '1'), 2],
			[key('p', 'a.spec.ts', '2'), 4],
			[key('p', 'b.spec.ts', '1'), 10],
		]);
		const listed = [
			[test('p', 'a.spec.ts', '1'), test('p', 'a.spec.ts', '2'), test('p', 'a.spec.ts', 'new')],
			[test('p', 'c.spec.ts', 'new')],
		];
		const { groups, missing } = timedGroups(listed, times);
		expect(groups.map((g) => g.seconds)).toEqual([[2, 4, 3], [4]]);
		expect(missing).toBe(2);
	});
});

describe('shardSeconds', () => {
	it("adds each file's setup once to its groups' times", () => {
		const setup = new Map([['p\ta', 20]]);
		expect(shardSeconds([group('a', 5), group('a', 3), group('b', 1)], setup)).toBe(29);
		expect(shardSeconds([group('b', 5)], setup)).toBe(5);
	});
});

describe('splitByTime', () => {
	it('gives each group, longest first, to the shard with the least time so far', () => {
		const groups = [group('a', 5), group('b', 4), group('c', 3), group('d', 2, 1), group('e', 1)];
		const shardOf = splitByTime(groups, 2);
		expect(shardOf).toEqual([0, 1, 1, 0, 1]);
		expect(shardsOf(groups, shardOf, 2).map((part) => shardSeconds(part, new Map()))).toEqual([
			8, 8,
		]);
	});

	it('makes the same split whatever the order of the groups', () => {
		const groups = Array.from({ length: 40 }, (_, i) => group(`f${i}`, (i * 7) % 11, i % 3));
		const shuffled = [...groups].reverse();
		const keysOf = (list: TestGroup[], shardOf: number[]) =>
			shardsOf(list, shardOf, 6).map((part) => part.map(({ key }) => key).sort());
		expect(keysOf(shuffled, splitByTime(shuffled, 6))).toEqual(
			keysOf(groups, splitByTime(groups, 6)),
		);
	});

	it('orders groups of equal time by their keys, and fills shards of equal time from the first', () => {
		// Tests of no time take the floor, so they spread over the shards rather than pile on one.
		const groups = [group('c', 2), group('a', 2), group('b', 2)];
		expect(splitByTime(groups, 3)).toEqual([2, 0, 1]);
		expect(splitByTime([group('a', 0), group('b', 0)], 2)).toEqual([0, 1]);
	});

	it('puts every group in exactly one shard, and leaves a shard empty only when groups run out', () => {
		const groups = Array.from({ length: 9 }, (_, i) => group(`f${i}`, i + 1));
		const parts = shardsOf(groups, splitByTime(groups, 4), 4);
		expect(
			parts
				.flat()
				.map(({ file }) => file)
				.sort(),
		).toEqual(groups.map(({ file }) => file).sort());
		expect(parts.every((part) => part.length > 0)).toBe(true);
		expect(
			shardsOf(groups.slice(0, 2), splitByTime(groups.slice(0, 2), 3), 3).map(
				(part) => part.length,
			),
		).toEqual([1, 1, 0]);
	});

	it("keeps a file's groups together in few shards when the file's setup is costly", () => {
		const groups = [group('x', 50), group('s', 10), group('s', 10), group('s', 10), group('s', 10)];
		groups.forEach((g, i) => {
			g.key = `${g.key}${i}`;
		});
		const setup = new Map([['p\ts', 20]]);
		const shardOf = splitByTime(groups, 2, setup);
		// Each part pays the setup only in a shard that does not hold the file yet, so all four go
		// to one shard: 60 s there and 50 s in the other, where two and two would take 70 and 90.
		expect(shardOf).toEqual([0, 1, 1, 1, 1]);
		expect(shardsOf(groups, shardOf, 2).map((part) => shardSeconds(part, setup))).toEqual([50, 60]);
	});

	it('splits tests that the times lack by their stand-in times', () => {
		const times = new Map([
			[key('p', 'a.spec.ts', '1'), 10],
			[key('p', 'b.spec.ts', '1'), 2],
		]);
		const listed = [
			[test('p', 'a.spec.ts', '1')],
			[test('p', 'a.spec.ts', 'new')],
			[test('p', 'b.spec.ts', '1')],
			[test('p', 'c.spec.ts', 'new')],
		];
		const { groups, missing } = timedGroups(listed, times);
		expect(missing).toBe(2);
		expect(groups.map((g) => g.seconds)).toEqual([[10], [10], [2], [6]]);
		expect(splitByTime(groups, 2)).toEqual([0, 1, 1, 0]);
	});
});

describe('groupsOf', () => {
	/** A suite of the given mode, with its tests and suites, and each test's worker. */
	const suite = (mode: string, children: (Suite | string)[], hooks: string[] = []): Suite => {
		const self: Suite = {
			suites: [],
			_parallelMode: mode,
			_hooks: hooks.map((type) => ({ type })),
			allTests: () => [],
		};
		const tests: TestCase[] = [];
		for (const child of children)
			if (typeof child === 'string')
				tests.push({
					parent: self,
					location: { file: '/t/a.spec.ts', line: 1, column: 1 },
					titlePath: () => ['', 'p', 'a.spec.ts', child],
					_workerHash: 'w',
					_requireFile: '/t/a.spec.ts',
				});
			else {
				child.parent = self;
				self.suites.push(child);
			}
		self.allTests = () => [...tests, ...self.suites.flatMap((inner) => inner.allTests())];
		return self;
	};
	const titles = (groups: TestCase[][]) => groups.map((g) => g.map((t) => t.titlePath().at(-1)));

	it('keeps a file that runs in order whole, and gives each parallel test a group', () => {
		expect(titles(groupsOf(suite('none', [suite('default', ['a', 'b'])]), 4))).toEqual([
			['a', 'b'],
		]);
		expect(titles(groupsOf(suite('none', [suite('parallel', ['a', 'b'])]), 4))).toEqual([
			['a'],
			['b'],
		]);
	});

	it('keeps a serial suite inside a parallel file whole', () => {
		const file = suite('parallel', ['a', suite('serial', ['b', 'c'])]);
		expect(titles(groupsOf(suite('none', [file]), 4))).toEqual([['a'], ['b', 'c']]);
	});

	it('shares parallel tests with a beforeAll hook out in groups of their count over the shards', () => {
		const file = suite('parallel', ['a', 'b', 'c', 'd', 'e'], ['beforeAll']);
		expect(titles(groupsOf(suite('none', [file]), 2))).toEqual([
			['a', 'b', 'c'],
			['d', 'e'],
		]);
	});
});

describe('the times file', () => {
	const pin = {
		project: 'p',
		file: 'slow.spec.ts',
		title: 'cold',
		seconds: 400,
		reason: 'slow when it runs first',
	};

	it('gives a hand-set time in place of the measured one, and keeps both', () => {
		const text = encodeShardTimes({
			tests: new Map([[key('p', 'slow.spec.ts', 'cold'), 144]]),
			setup: new Map(),
			pinned: [pin],
		});
		const decoded = decodeShardTimes(text);
		expect(decoded.tests.get(key('p', 'slow.spec.ts', 'cold'))).toBe(400);
		expect(decoded.pinned).toEqual([pin]);
		expect(text).toContain('"cold": 144');
	});

	it('keeps the hand-set times through a refresh, and only the selected tests and files', () => {
		const recorded = decodeShardTimes(
			encodeShardTimes({ tests: new Map(), setup: new Map(), pinned: [pin] }),
		);
		const measured = {
			tests: new Map([
				[key('p', 'slow.spec.ts', 'cold'), 150],
				[key('p', 'gone.spec.ts', 'old'), 9],
			]),
			setup: new Map([
				['p\tslow.spec.ts', 3],
				['p\tgone.spec.ts', 2],
			]),
		};
		const refreshed = refreshShardTimes(
			measured,
			recorded,
			new Set([key('p', 'slow.spec.ts', 'cold')]),
			new Set(['p\tslow.spec.ts']),
		);
		expect([...refreshed.tests]).toEqual([[key('p', 'slow.spec.ts', 'cold'), 150]]);
		expect([...refreshed.setup]).toEqual([['p\tslow.spec.ts', 3]]);
		expect(refreshed.pinned).toEqual([pin]);
		expect(
			decodeShardTimes(encodeShardTimes(refreshed)).tests.get(key('p', 'slow.spec.ts', 'cold')),
		).toBe(400);
	});

	it('keeps whole seconds by project, file and title, in sorted order', () => {
		const times = new Map([
			[key('p', 'b.spec.ts', 'x'), 2.6],
			[key('p', 'a.spec.ts', 'y › z'), 0.4],
			[key('q', 'a.spec.ts', 'x'), 61.5],
		]);
		const setup = new Map([
			[key('p', 'b.spec.ts', '').slice(0, -1), 251.6],
			[key('p', 'a.spec.ts', '').slice(0, -1), 0.3],
		]);
		const text = encodeShardTimes({ tests: times, setup });
		const tests = text.slice(text.indexOf('"tests"'));
		expect(tests.indexOf('"a.spec.ts"')).toBeLessThan(tests.indexOf('"b.spec.ts"'));
		const decoded = decodeShardTimes(text);
		// A setup under half a second is left out.
		expect([...decoded.setup]).toEqual([['p\tb.spec.ts', 252]]);
		expect([...decoded.tests]).toEqual([
			[key('p', 'a.spec.ts', 'y › z'), 0],
			[key('p', 'b.spec.ts', 'x'), 3],
			[key('q', 'a.spec.ts', 'x'), 62],
		]);
	});
});

describe('checkShardRecords', () => {
	const selection = ['p\ta\t1', 'p\ta\t2', 'p\tb\t1'];
	const record = (
		shard: number,
		tests: string[],
		extra: Partial<ShardRecord> = {},
	): ShardRecord => ({
		job: 'browser',
		shard,
		total: 2,
		selected: selection.length,
		digest: selectionDigest(selection),
		seconds: 60,
		assigned: tests.length,
		tests,
		...(shard === 1 ? { selection } : {}),
		...extra,
	});

	it('passes when every selected test ran in exactly one shard', () => {
		const { lines, problems } = checkShardRecords(
			[record(1, ['p\ta\t1', 'p\ta\t2']), record(2, ['p\tb\t1'])],
			['browser'],
		);
		expect(problems).toEqual([]);
		expect(lines[0]).toStartWith('browser: 2 shards ran 3 tests, each in one shard, of the 3');
	});

	it('fails on a job that selects no tests', () => {
		const empty = { selected: 0, digest: selectionDigest([]), selection: [] };
		const { problems } = checkShardRecords(
			[record(1, [], empty), record(2, [], { ...empty, selection: undefined })],
			['browser'],
		);
		expect(problems).toEqual(['browser: the job selects no tests']);
	});

	it('fails on a job with no records, and on a shard that wrote none', () => {
		const { problems } = checkShardRecords([record(1, selection)], ['browser', 'browser-heavy']);
		expect(problems).toEqual([
			'browser: no record from shard 2',
			'browser-heavy: no shard wrote its record',
		]);
	});

	it('fails on a test that ran in no shard or in two', () => {
		const twice = checkShardRecords(
			[record(1, ['p\ta\t1', 'p\ta\t2']), record(2, ['p\tb\t1', 'p\ta\t2'])],
			['browser'],
		).problems;
		expect(twice).toEqual(['browser: tests in two shards:\n  p › a › 2']);
		const unrun = checkShardRecords(
			[record(1, ['p\ta\t1', 'p\ta\t2']), record(2, [])],
			['browser'],
		).problems;
		expect(unrun).toEqual(['browser: tests that ran in no shard:\n  p › b › 1']);
	});

	it('fails on a shard that ran fewer tests than its split gave it', () => {
		const { problems } = checkShardRecords(
			[record(1, ['p\ta\t1', 'p\ta\t2']), record(2, [], { assigned: 1 })],
			['browser'],
		);
		expect(problems).toContain('browser: shard 2 ran 0 tests where the split gave it 1');
	});

	it('fails when the shards split different selections', () => {
		const { problems } = checkShardRecords(
			[record(1, ['p\ta\t1', 'p\ta\t2']), record(2, ['p\tb\t1'], { digest: 'other' })],
			['browser'],
		);
		expect(problems[0]).toStartWith('browser: the shards disagree on digest');
	});
});
