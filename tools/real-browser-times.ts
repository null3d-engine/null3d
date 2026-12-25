// Writes the real-browser shards' page times, tests/lib/page-seconds.json, from the page times that
// CI's real-browser jobs keep in their artifacts, so the shards split each browser's plan by what
// its pages take there:
//   bun tools/real-browser-times.ts --run <id>    take the times of that CI run; give it more than
//                                                 once for the median of several runs
// It keeps each run's times in a file of its own under target/, and a later call reads them from
// there. It needs the GitHub CLI. `.dev/devices.md` says when to run it.
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	PAGE_TIMES_FILE,
	type PageTimes,
	pageTimesOf,
	type RunReading,
	type ShardTimes,
	wholeReading,
} from '../tests/lib/page-times.ts';
import { gh, ghBytes } from './lib/gh.ts';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const runs = args.flatMap((arg, at) =>
	arg === '--run' && args[at + 1] ? [args[at + 1] as string] : [],
);
if (runs.length === 0) {
	console.error('usage: bun tools/real-browser-times.ts --run <id> [--run <id>...]');
	process.exit(2);
}

/** Runs a command, and gives its output, or throws with its error output. */
function run(command: string[], cwd = root): string {
	const result = Bun.spawnSync(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
	if (result.exitCode !== 0)
		throw new Error(`${command.join(' ')} failed:\n${result.stderr.toString()}`);
	return result.stdout.toString();
}

/** Every file below `folder` with the name `name`. */
function filesNamed(folder: string, name: string): string[] {
	return readdirSync(folder, { recursive: true, encoding: 'utf8' })
		.map((file) => join(folder, file))
		.filter((file) => file.endsWith(`/${name}`) && statSync(file).isFile());
}

/**
 * The page times of CI run `id`, one entry for each file that a shard kept. The artifacts' names
 * give the browser, such as real-browser-runs-Safari-3 and real-browser-runs-Safari-prebuilt.
 * Throws for a run that has not passed, which may lack shards.
 */
function runTimes(id: string): RunReading {
	const conclusion = gh(
		['api', `repos/{owner}/{repo}/actions/runs/${id}`, '--jq', '.conclusion'],
		root,
	).trim();
	if (conclusion !== 'success')
		throw new Error(
			`CI run ${id} has ${conclusion ? `ended with ${conclusion}` : 'not ended'}: read one that passed, which holds every shard`,
		);
	const times: ShardTimes[] = [];
	// A run keeps more artifacts than one page of the list holds.
	const artifacts = gh(
		[
			'api',
			'--paginate',
			`repos/{owner}/{repo}/actions/runs/${id}/artifacts?per_page=100`,
			'--jq',
			'.artifacts[] | {id, name}',
		],
		root,
	)
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { id: number; name: string })
		.filter(({ name }) => name.startsWith('real-browser-runs-'));
	if (artifacts.length === 0) throw new Error(`CI run ${id} kept no real-browser runs`);
	const work = mkdtempSync(join(tmpdir(), 'real-browser-times-'));
	try {
		for (const artifact of artifacts) {
			const browser = /^real-browser-runs-(\w+)-(?:\d+|prebuilt)$/.exec(artifact.name)?.[1];
			if (!browser) continue;
			const folder = join(work, String(artifact.id));
			const zip = `${folder}.zip`;
			writeFileSync(
				zip,
				ghBytes(['api', `repos/{owner}/{repo}/actions/artifacts/${artifact.id}/zip`], root),
			);
			run(['unzip', '-q', '-o', zip, '-d', folder]);
			for (const file of filesNamed(folder, 'page-times.json'))
				times.push({ browser, pages: JSON.parse(readFileSync(file, 'utf8')) });
			rmSync(zip);
			rmSync(folder, { recursive: true, force: true });
		}
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	console.log(`CI run ${id}: ${artifacts.length} real-browser shards`);
	return { shards: artifacts.length, times };
}

/** Each run's times stay in a file of their own, so a reading that stops early keeps them. */
const kept = join(root, 'target/real-browser-times');
mkdirSync(kept, { recursive: true });
const times = runs.flatMap((id) => {
	const file = join(kept, `${id}.json`);
	if (!existsSync(file)) {
		// The file takes its name once it is whole.
		writeFileSync(`${file}.part`, JSON.stringify(runTimes(id)));
		renameSync(`${file}.part`, file);
	}
	const reading = wholeReading(readFileSync(file, 'utf8'));
	if (!reading)
		throw new Error(
			`${file} holds no whole reading of CI run ${id}: delete it, and read the run again`,
		);
	return reading.times;
});

const table: PageTimes = { runs: runs.map(Number), browsers: pageTimesOf(times) };
writeFileSync(join(root, PAGE_TIMES_FILE), `${JSON.stringify(table, null, '\t')}\n`);
// The repository's formatter keeps short lists on one line, as the check of each commit asks.
run(['bunx', 'biome', 'format', '--write', PAGE_TIMES_FILE]);
for (const [browser, pages] of Object.entries(table.browsers))
	console.log(`${browser}: ${Object.keys(pages).length} pages in ${PAGE_TIMES_FILE}`);
