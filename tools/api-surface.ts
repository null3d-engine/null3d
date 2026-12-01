// Checks that each published package's public API matches the snapshot that git keeps beside it,
// `packages/<name>/api-snapshot.txt`, and fails with the difference when one does not. A change to
// the API updates the snapshot in the same change, so a reviewer reads the change in its diff
// (tools/lib/api-surface.ts). The engine's declarations name the shader features, so the commands
// in package.json bring the shader modules up to date first.
//   bun tools/api-surface.ts            compare every package's API with its snapshot
//   bun tools/api-surface.ts --update   write every snapshot from the API
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
	readSurfaces,
	SNAPSHOT,
	snapshotPath,
	surfaceDifferences,
	UPDATE_COMMAND,
} from './lib/api-surface.ts';

const ROOT = join(import.meta.dirname, '..');

/** The most lines of difference that a package prints. */
const MOST_LINES = 200;

/** The difference between a snapshot and the API as git prints it, cut to `MOST_LINES` lines. */
function difference(snapshot: string | undefined, surface: string | undefined): string {
	const dir = mkdtempSync(join(tmpdir(), 'null3d-api-'));
	try {
		writeFileSync(join(dir, 'snapshot'), snapshot ?? '');
		writeFileSync(join(dir, 'api'), surface ?? '');
		let text = '';
		try {
			execFileSync('git', ['diff', '--no-index', '--no-color', 'snapshot', 'api'], {
				cwd: dir,
				encoding: 'utf8',
			});
		} catch (error) {
			// git exits with 1 when the files differ, and prints the difference. Any other exit is a
			// fault of its own.
			const { status, stdout } = error as { status?: number; stdout?: string };
			if (status !== 1) throw error;
			text = `${stdout ?? ''}`;
		}
		const lines = text.split('\n').filter((line) => !/^(diff |index |--- |\+\+\+ )/.test(line));
		const cut = lines.length > MOST_LINES;
		return [
			...lines.slice(0, MOST_LINES),
			...(cut ? [`... and ${lines.length - MOST_LINES} more lines`] : []),
		]
			.join('\n')
			.trimEnd();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function main(): void {
	const update = process.argv.includes('--update');
	const started = performance.now();
	const surfaces = readSurfaces(ROOT);
	const differences = surfaceDifferences(ROOT, surfaces);
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	if (update) {
		for (const { folder, surface } of differences) {
			const path = snapshotPath(ROOT, folder);
			if (surface === undefined) rmSync(path);
			else writeFileSync(path, surface);
			console.log(`${surface === undefined ? 'removed' : 'wrote'} ${relative(ROOT, path)}`);
		}
		console.log(
			`${differences.length} of ${surfaces.size} snapshots changed, in ${seconds} s. Commit them with the change to the API.`,
		);
		return;
	}
	for (const { folder, snapshot, surface } of differences) {
		const path = relative(ROOT, snapshotPath(ROOT, folder));
		const what =
			surface === undefined
				? `${path} belongs to no published package`
				: snapshot === undefined
					? `${path} is missing`
					: `the API of packages/${folder} differs from ${path}`;
		console.error(`\n${what}:\n${difference(snapshot, surface)}`);
	}
	if (differences.length > 0) {
		console.error(
			`\n${differences.length} of ${surfaces.size} packages differ from their ${SNAPSHOT}. When the change to the API is meant, run \`${UPDATE_COMMAND}\` and commit the snapshots with it. Otherwise undo the change to the API.`,
		);
		process.exit(1);
	}
	console.log(
		`The API of each of ${surfaces.size} packages matches its snapshot, in ${seconds} s.`,
	);
}

if (import.meta.main) main();
