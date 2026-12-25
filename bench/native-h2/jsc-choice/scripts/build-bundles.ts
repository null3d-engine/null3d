// Builds the JavaScript that the test apps run, into bundles/:
//   canonical/  the replay and scene bundles as the repository's own build scripts write them
//   es2017/     the same two bundles with newer syntax rewritten, after stand-ins for the library
//               functions that the oldest engine does not have
//   bridge/     the zero-copy proof with newer syntax rewritten and no stand-in
// Run with: bun bench/native-h2/jsc-choice/scripts/build-bundles.ts

import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ESBUILD = 'esbuild@0.28.1';

const root = join(import.meta.dir, '..');
const spikes = join(root, '..');

function run(command: string[]): void {
	const result = Bun.spawnSync(command, { stdout: 'inherit', stderr: 'inherit' });
	if (result.exitCode !== 0) throw new Error(`failed: ${command.join(' ')}`);
}

/** Runs the repository's build scripts, and puts back the recorded workload that they rewrite. */
function buildSources(): void {
	const recorded = join(spikes, 'replay/workload.json');
	const workload = readFileSync(recorded);
	for (const script of [
		'tools/build-replay.ts',
		'tools/build-scene.ts',
		'zero-copy-spike/tools/build-harness.ts',
	])
		run(['bun', join(spikes, script)]);
	writeFileSync(recorded, workload);
}

/** Rewrites syntax only. It adds no missing library function, so a missing one still fails. */
function lower(source: string, output: string): void {
	run([
		'bunx',
		ESBUILD,
		source,
		'--target=es2017',
		'--format=iife',
		'--log-level=warning',
		`--outfile=${output}`,
	]);
	console.log(`${output}: ${statSync(output).size} bytes`);
}

buildSources();
const standIns = readFileSync(join(root, 'scripts/stand-ins.js'), 'utf8');

for (const name of ['canonical', 'es2017', 'bridge'])
	mkdirSync(join(root, 'bundles', name), { recursive: true });

for (const [folder, file] of [
	['replay', 'replay-bench.js'],
	['scene', 'scene-bench.js'],
] as const) {
	const source = join(spikes, folder, file);
	copyFileSync(source, join(root, 'bundles/canonical', file));
	const lowered = join(root, 'bundles/es2017', file);
	lower(source, lowered);
	writeFileSync(lowered, `${standIns}${readFileSync(lowered, 'utf8')}`);
}
lower(join(spikes, 'zero-copy-spike/js/harness.js'), join(root, 'bundles/bridge/harness.js'));
