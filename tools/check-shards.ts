// Checks that the shards of CI's browser jobs, which split their tests by time, ran every test that
// their job selects, each in exactly one shard. Each shard records its split and the tests that it
// ran (`tests/lib/time-shards-reporter.ts`), and the check job downloads the records into one folder:
//   bun tools/check-shards.ts <folder> <job...>
// It fails when a job has no record from one of its shards, when the shards made their split from
// different selections, when a shard ran other tests than its split gave it, or when a test ran in
// no shard or in two.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkShardRecords, type ShardRecord } from './lib/shard-times.ts';

const [folder, ...jobs] = process.argv.slice(2);
if (!folder || jobs.length === 0) {
	console.error('usage: bun tools/check-shards.ts <folder> <job...>');
	process.exit(2);
}
const records = readdirSync(folder)
	.filter((name) => name.endsWith('.json'))
	.map((name) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as ShardRecord);
const { lines, problems } = checkShardRecords(records, jobs);
for (const line of lines) console.log(line);
// A workflow command's message holds its line breaks as escapes.
const escaped = (text: string) =>
	text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
for (const problem of problems) console.log(`::error title=Shard split::${escaped(problem)}`);
if (problems.length > 0) process.exit(1);
