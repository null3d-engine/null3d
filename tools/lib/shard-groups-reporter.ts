// A Playwright reporter for tools/lib/shard-list.ts. With `playwright test --list`, it prints the tests
// in Playwright's groups and in its order of groups (`shard-groups.ts`), which is not the order of
// `--list`. A shard takes each group whole. Each group starts with a `#group` line, and each test
// follows on a line as the list reporter writes it.
import { relative } from 'node:path';
import { groupsOf, type Suite, type TestCase } from './shard-groups.ts';
import { GROUP_LINE } from './shard-times.ts';

/** The error that Playwright reports when a test file fails to load. */
interface TestError {
	message?: string;
	value?: string;
	stack?: string;
}

/** The field of Playwright's configuration that the lines read. */
interface FullConfig {
	rootDir: string;
}

/** A test as the list reporter writes it: its project, file, line and column, and title path. */
function listLine(config: FullConfig, test: TestCase): string {
	const [, project, , ...titles] = test.titlePath();
	const { file, line, column } = test.location;
	return `  [${project}] › ${relative(config.rootDir, file)}:${line}:${column} › ${titles.join(' › ')}`;
}

export default class ShardGroupsReporter {
	printsToStdio(): boolean {
		return true;
	}

	onBegin(config: FullConfig, root: Suite): void {
		const lines: string[] = [];
		for (const project of root.suites)
			for (const group of groupsOf(project)) {
				lines.push(GROUP_LINE);
				for (const test of group) lines.push(listLine(config, test));
			}
		process.stdout.write(`${lines.join('\n')}\n`);
	}

	onError(error: TestError): void {
		process.stderr.write(`${error.message ?? error.value ?? error.stack ?? String(error)}\n`);
	}
}
