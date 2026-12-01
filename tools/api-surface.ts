// Checks that each published package's public API matches the snapshot that git keeps beside it,
// `packages/<name>/api-snapshot.txt`, and fails with the difference when one does not. A change to
// the API updates the snapshot in the same change, so a reviewer reads the change in its diff
// (tools/lib/api-surface.ts). The engine's declarations name the shader features, so the commands
// in package.json bring the shader modules up to date first.
//   bun tools/api-surface.ts            compare every package's API with its snapshot
//   bun tools/api-surface.ts --update   write every snapshot from the API
import { join, relative } from 'node:path';
import {
	readSurfaces,
	SNAPSHOT,
	snapshotDiff,
	snapshotPath,
	surfaceDifferences,
	UPDATE_COMMAND,
	writeSnapshots,
} from './lib/api-surface.ts';

const ROOT = join(import.meta.dirname, '..');

function main(): void {
	const update = process.argv.includes('--update');
	const started = performance.now();
	const surfaces = readSurfaces(ROOT);
	const differences = surfaceDifferences(ROOT, surfaces);
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	if (update) {
		for (const line of writeSnapshots(ROOT, differences)) console.log(line);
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
		console.error(`\n${what}:\n${snapshotDiff(snapshot, surface)}`);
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

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		// A fault that the check names, such as an export without a declaration, needs its message,
		// not the tool's stack.
		console.error(`error: ${(error as Error).message}`);
		process.exit(1);
	}
}
