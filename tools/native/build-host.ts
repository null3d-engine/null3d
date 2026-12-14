// Builds the shared native host with JavaScriptCore and runs the host script test. Run from the
// repository root:
//   bun tools/native/build-host.ts
//
// The host build is macOS for now. The CI native-host job runs this script; other platforms join it in A1.

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildNative, run } from '../build-native';

const ROOT = join(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-host');

if (process.platform !== 'darwin') {
	throw new Error('the native host build is macOS only for now');
}

const native = await buildNative();
mkdirSync(OUT, { recursive: true });
const binary = join(OUT, 'null3d-host');

const command = [
	native.cxx,
	'-std=c++20',
	'-O2',
	'-Wall',
	'-Wextra',
	'-Werror',
	'-pthread',
	'-I',
	join(ROOT, 'native/host'),
	'-I',
	join(ROOT, 'platforms/macos'),
	'-I',
	join(ROOT, 'crates/null3d-native/include'),
	join(ROOT, 'native/host/memory_bridge.cpp'),
	join(ROOT, 'native/host/text.cpp'),
	join(ROOT, 'native/host/platform.cpp'),
	join(ROOT, 'native/host/host.cpp'),
	join(ROOT, 'native/host/jsc_glue.cpp'),
	join(ROOT, 'platforms/macos/headless_platform.cpp'),
	join(ROOT, 'tests/native/host.cpp'),
	native.path,
	`-Wl,-rpath,${dirname(native.path)}`,
	'-framework',
	'JavaScriptCore',
	'-o',
	binary,
];

await run(command);
await run([binary, join(ROOT, 'tests/native/host.js')]);
