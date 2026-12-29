// The CI jobs that split their tests between shards by time, and the tests of each, in the groups
// that a shard takes whole. Both come from the workflow: such a job names itself to the reporter that
// makes the split, and its test command says which tests it selects. `tools/shard-plan.ts` counts the
// shards from them before the jobs start, and `tools/shard-times.ts` models a refresh of their times.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRODUCTION_PAGES_SWITCH } from '../../tests/lib/server.ts';
import type { ListedTest } from './shard-groups.ts';
import { parseTestGroups } from './shard-times.ts';
import { playwrightNodeOptions } from './source-condition.ts';

/** The workflow whose jobs split by time. */
export const WORKFLOW = '.github/workflows/ci.yml';
/** The variable by which a step turns the split on (`tests/lib/time-shards-reporter.ts`). */
const TIME_SHARDS = 'NULL3D_TIME_SHARDS';
/** The command that runs browser tests, with its arguments. */
const TEST_COMMAND = /\bbun run test:browser (.+)$/m;
/** A shell word: a quoted text or a run of characters without a space. */
const WORD = /"([^"]*)"|'([^']*)'|(\S+)/g;

/** The parts of the workflow that the split reads. */
export interface ShardWorkflow {
	env?: Record<string, string>;
	jobs: Record<
		string,
		{
			env?: Record<string, string>;
			strategy?: { matrix?: { shard?: number[] | string } };
			steps?: { run?: string; env?: Record<string, string> }[];
		}
	>;
}

/** A job whose shards split their tests by time. */
export interface TimeSplitJob {
	name: string;
	/** The arguments that select the job's tests, without the shard and the workers. */
	selection: string[];
	/** The count of shards that the workflow writes, or undefined when the plan's output sets it. */
	shards: number | undefined;
}

export const readShardWorkflow = (root: string): ShardWorkflow =>
	Bun.YAML.parse(readFileSync(join(root, WORKFLOW), 'utf8')) as ShardWorkflow;

/** The jobs of a workflow that split by time, with the tests that each one's command selects. */
export function timeSplitJobs({ env, jobs }: ShardWorkflow): TimeSplitJob[] {
	return Object.entries(jobs).flatMap(([name, job]) => {
		const step = job.steps?.find((candidate) => candidate.env?.[TIME_SHARDS] !== undefined);
		if (!step) return [];
		const command = TEST_COMMAND.exec(step.run ?? '')?.[1];
		if (!command) throw new Error(`${WORKFLOW}: ${name} splits by time and runs no browser tests`);
		// The split and its limit hold for shards of one worker.
		if (!/(?:^|\s)--workers=1(?:\s|$)/.test(command))
			throw new Error(`${WORKFLOW}: ${name} splits by time, so it must run --workers=1`);
		const variables = { ...env, ...job.env, ...step.env };
		const selection = [...command.replace(/\$\{\{.*?\}\}/g, '').matchAll(WORD)]
			.map(([, double, single, bare]) => single ?? double ?? bare ?? '')
			.filter((word) => !/^--(?:shard|workers)=/.test(word))
			.map((word) =>
				word.replace(/\$(\w+)/g, (_, variable: string) => {
					const value = variables[variable];
					if (value === undefined)
						throw new Error(`${WORKFLOW}: ${name} names $${variable}, which it does not set`);
					return value;
				}),
			);
		const shards = job.strategy?.matrix?.shard;
		return [{ name, selection, shards: Array.isArray(shards) ? shards.length : undefined }];
	});
}

/** A job's tests as Playwright lists them, by their groups, which starts no browser. */
export function listShardGroups(root: string, { name, selection }: TimeSplitJob): ListedTest[][] {
	const result = Bun.spawnSync(
		[
			...['bunx', 'playwright', 'test', '--list'],
			...['--reporter', join(root, 'tools/lib/shard-groups-reporter.ts')],
			...selection,
		],
		{
			cwd: join(root, 'tests'),
			env: {
				...process.env,
				CI: '1',
				[PRODUCTION_PAGES_SWITCH]: 'skip',
				NODE_OPTIONS: playwrightNodeOptions(),
			},
			stdout: 'pipe',
			stderr: 'pipe',
		},
	);
	const output = result.stdout.toString();
	if (result.exitCode !== 0) {
		const errors = result.stderr.toString();
		const signal = result.signalCode ? `, signal ${result.signalCode}` : '';
		const detail = errors ? `\n${errors.slice(0, 2000)}` : '';
		const listed = output ? `\n${output.slice(0, 2000)}` : '';
		throw new Error(
			`Playwright could not list the tests of ${name}: exitCode ${result.exitCode}${signal}, stdout ${output.length} bytes, stderr ${errors.length} bytes${detail}${listed}`,
		);
	}
	return parseTestGroups(output);
}
