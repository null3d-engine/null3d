// A Playwright reporter for tools/shard-times.ts. With `playwright test --list`, it prints the tests
// in Playwright's groups and in its order of groups (`shard-groups.ts`), which is not the order of
// `--list`. A shard takes each group whole. Each group starts with a `#group` line, and each test
// follows on a line as the list reporter writes it.
import { relative } from 'node:path';
import { groupsOf, type Suite, type TestCase } from './shard-groups.ts';
import { GROUP_LINE } from './shard-times.ts';

/** The variable that gives the count of shards, which sizes the groups of parallel tests with hooks. */
export const SHARD_TOTAL_ENV = 'NULL3D_SHARD_TOTAL';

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
		const parallelism = Number(process.env[SHARD_TOTAL_ENV] ?? '1');
		const lines: string[] = [];
		for (const project of root.suites)
			for (const group of groupsOf(project, parallelism)) {
				lines.push(GROUP_LINE);
				for (const test of group) lines.push(listLine(config, test));
			}
		process.stdout.write(`${lines.join('\n')}\n`);
	}
}
