import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { readShardWorkflow, type ShardWorkflow, timeSplitJobs } from './shard-list.ts';

const job = (run: string, shard?: number[] | string): ShardWorkflow['jobs'][string] => ({
	env: { WORDS: 'one|two' },
	strategy: { matrix: { shard } },
	steps: [{ run: 'bun install' }, { run, env: { NULL3D_TIME_SHARDS: 'x' } }],
});
/** An expression as the workflow writes it. */
const expression = (text: string) => `\${{ ${text} }}`;
const SHARD = `--shard=${expression('matrix.shard')}/${expression('strategy.job-total')}`;

describe('timeSplitJobs', () => {
	it("reads each job's selection from its own command, with the workflow's variables in place", () => {
		const jobs = timeSplitJobs({
			env: { ALL: 's6 on ' },
			jobs: {
				planned: job(
					`bun run test:browser --grep-invert "$ALL|$WORDS" ${SHARD} --workers=1`,
					'a list from the plan',
				),
				fixed: job(`bun run test:browser shaders.spec.ts ${SHARD} --workers=1`, [1, 2, 3]),
				other: { steps: [{ run: 'bun run test:browser --workers=1' }] },
			},
		});
		expect(jobs).toEqual([
			{ name: 'planned', selection: ['--grep-invert', 's6 on |one|two'], shards: undefined },
			{ name: 'fixed', selection: ['shaders.spec.ts'], shards: 3 },
		]);
	});

	it('refuses a job that runs two workers, no browser tests, or a variable that is not set', () => {
		const read = (run: string) => () => timeSplitJobs({ jobs: { a: job(run) } });
		expect(read(`bun run test:browser a ${SHARD}`)).toThrow('--workers=1');
		expect(read('bun test')).toThrow('runs no browser tests');
		expect(read('bun run test:browser --grep "$GONE" --workers=1')).toThrow('$GONE');
	});

	it("finds CI's browser job, whose count comes from the plan", () => {
		const jobs = timeSplitJobs(readShardWorkflow(join(import.meta.dirname, '../..')));
		expect(jobs.find(({ name }) => name === 'browser')).toMatchObject({ shards: undefined });
	});
});
