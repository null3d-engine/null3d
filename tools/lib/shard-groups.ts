// Playwright's groups of tests: the tests that it keeps together on one worker, and so in one shard.
// A file that runs its tests in order is one group, and each test of a file that runs its tests in
// parallel is a group of its own. Playwright orders a project's groups by the worker that each needs
// before their files, so a file whose options start a worker of its own comes after the files that
// share the default one. The grouping repeats Playwright's own and reads fields of its test objects,
// so a Playwright upgrade may need it changed; it stops with an error when they are gone. Playwright
// is installed for the tests only, so the types below name just what the grouping reads.
import { relative } from 'node:path';

/** The fields of Playwright's suite objects that the grouping reads. */
export interface Suite {
	suites: Suite[];
	parent?: Suite;
	allTests(): TestCase[];
	_parallelMode?: string;
	_hooks?: { type: string }[];
}

/** The fields of Playwright's test objects that the grouping and the lines read. */
export interface TestCase {
	parent: Suite;
	location: { file: string; line: number; column: number };
	titlePath(): string[];
	_workerHash?: string;
	_requireFile?: string;
}

/** One test as the shard tools name it: its project, its file from the test folder, and its titles. */
export interface ListedTest {
	project: string;
	file: string;
	title: string;
}

/** One file's tests of one worker, sorted into the kinds of group that Playwright makes. */
interface FileTests {
	inOrder: TestCase[];
	parallel: Map<Suite | TestCase, TestCase[]>;
	parallelWithHooks: TestCase[];
}

/**
 * A project's groups in Playwright's order: by worker, then by file. In a file, the tests that run in
 * order come first as one group, then each parallel test, or each serial suite inside a parallel one,
 * as a group of its own. Parallel tests with `beforeAll` or `afterAll` hooks share groups of about
 * their count over `parallelism`, which Playwright sets to the count of shards.
 */
export function groupsOf(project: Suite, parallelism: number): TestCase[][] {
	const byWorker = new Map<string, Map<string, FileTests>>();
	for (const test of project.allTests()) {
		if (test._workerHash === undefined || test._requireFile === undefined)
			throw new Error(
				"Playwright's test objects no longer have the fields that the shard grouping reads; update tools/lib/shard-groups.ts",
			);
		let files = byWorker.get(test._workerHash);
		if (!files) {
			files = new Map();
			byWorker.set(test._workerHash, files);
		}
		let file = files.get(test._requireFile);
		if (!file) {
			file = { inOrder: [], parallel: new Map(), parallelWithHooks: [] };
			files.set(test._requireFile, file);
		}
		let insideParallel = false;
		let outermostInOrder: Suite | undefined;
		let hasAllHooks = false;
		for (let parent: Suite | undefined = test.parent; parent; ) {
			if (parent._parallelMode === 'serial' || parent._parallelMode === 'default')
				outermostInOrder = parent;
			insideParallel ||= parent._parallelMode === 'parallel';
			hasAllHooks ||= (parent._hooks ?? []).some(
				({ type }) => type === 'beforeAll' || type === 'afterAll',
			);
			parent = parent.parent;
		}
		if (!insideParallel) file.inOrder.push(test);
		else if (hasAllHooks && !outermostInOrder) file.parallelWithHooks.push(test);
		else {
			const key = outermostInOrder ?? test;
			const group = file.parallel.get(key);
			if (group) group.push(test);
			else file.parallel.set(key, [test]);
		}
	}
	const groups: TestCase[][] = [];
	for (const files of byWorker.values())
		for (const { inOrder, parallel, parallelWithHooks } of files.values()) {
			if (inOrder.length > 0) groups.push(inOrder);
			groups.push(...parallel.values());
			const size = Math.ceil(parallelWithHooks.length / parallelism);
			for (let at = 0; at < parallelWithHooks.length; at += size)
				groups.push(parallelWithHooks.slice(at, at + size));
		}
	return groups;
}

/** A test's project, file and titles, with the file from the folder that `rootDir` names. */
export function listedTest(rootDir: string, test: TestCase): ListedTest {
	const [, project = '', , ...titles] = test.titlePath();
	return { project, file: relative(rootDir, test.location.file), title: titles.join(' › ') };
}
