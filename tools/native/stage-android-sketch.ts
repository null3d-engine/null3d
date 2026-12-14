// Copies one native sketch build into the live Android app's assets, replacing the generated sketch
// files while keeping the app's own scripts. Run from the repository root after
// tools/native/build-sketch.ts:
//   bun tools/native/stage-android-sketch.ts --source target/native/ci

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_SOURCE = join(ROOT, 'target/native/ci');
const DEFAULT_DEST = join(ROOT, 'platforms/android/live/src/main/assets');
const GENERATED = [
	'sketch.js',
	'worker.js',
	'sketch.js.map',
	'worker.js.map',
	'assets',
	'native',
	'samples',
	'tests',
	'null3d-native.json',
	'null3d-third-party-notices.txt',
];

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
	const at = args.indexOf(name);
	if (at === -1) return fallback;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return resolve(ROOT, value);
};
const source = option('--source', relative(ROOT, DEFAULT_SOURCE));
const dest = option('--dest', relative(ROOT, DEFAULT_DEST));
const manifest = join(source, 'null3d-native.json');
if (!existsSync(manifest)) {
	throw new Error(`missing ${manifest}; run bun tools/native/build-sketch.ts first`);
}
const built = JSON.parse(readFileSync(manifest, 'utf8')) as { sketch?: string; assets?: string[] };
if (built.sketch !== 'sketch.js' || !Array.isArray(built.assets))
	throw new Error(`${manifest} is not a native sketch build`);
if (!existsSync(dest)) mkdirSync(dest, { recursive: true });
for (const name of GENERATED) rmSync(join(dest, name), { recursive: true, force: true });
let copied = 0;
for (const entry of readdirSync(source, { withFileTypes: true })) {
	cpSync(join(source, entry.name), join(dest, entry.name), { recursive: true });
	copied++;
}
console.log(`Staged ${copied} entries from ${relative(ROOT, source)} into ${relative(ROOT, dest)}`);
