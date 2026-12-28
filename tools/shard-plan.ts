// Works out how many shards each CI job that splits its tests by time takes, from the tests that the
// job selects and their recorded times in tests/shard-times.json:
//   bun run test:browser-plan
// It takes the fewest shards that keep every shard's job within CI's limit of 20 minutes on the
// slowest machine measured. A test with no recorded time counts as a minute, so a new feature's tests
// bring the shards that they need to the run that first holds them. CI runs this in a job before the
// shards. A job whose matrix reads the plan's output takes that count, so nobody sets it, and for a
// job whose matrix lists its shards the plan fails when they are too few. It also fails when a test,
// or a group of tests that stays whole, cannot fit in a shard of its own.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listShardGroups, readShardWorkflow, timeSplitJobs } from './lib/shard-list.ts';
import {
	decodeShardTimes,
	planJob,
	SHARD_TIMES_FILE,
	slowJobMinutes,
	UNRECORDED_SECONDS,
} from './lib/shard-times.ts';

const root = join(import.meta.dirname, '..');
const times = decodeShardTimes(readFileSync(join(root, SHARD_TIMES_FILE), 'utf8'));
for (const job of timeSplitJobs(readShardWorkflow(root))) {
	const listed = listShardGroups(root, job);
	const { shards, slowest, missing } = planJob(job, listed, times);
	console.log(
		`${job.name}: ${listed.flat().length} tests take ${shards} shards. The slowest holds ${(slowest / 60).toFixed(1)} minutes of tests, and its job takes ${slowJobMinutes(slowest).toFixed(1)} minutes on a slow machine.`,
	);
	if (missing > 0)
		console.log(
			`  ${missing} tests have no time in ${SHARD_TIMES_FILE} and count as ${UNRECORDED_SECONDS} s each.`,
		);
	// The step's output, which the matrix of the job reads.
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`${job.name}=${JSON.stringify(Array.from({ length: shards }, (_, i) => i + 1))}\n`,
		);
}
