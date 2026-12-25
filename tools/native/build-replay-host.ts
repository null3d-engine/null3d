// Builds the Rust replay static library and the native host, then runs the headless Dawn replay
// test. Run from the repository root:
//   bun tools/native/build-replay-host.ts

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { run } from '../build-native';
import { prepareDawn } from '../lib/native-dawn';
import { buildNativeReplay } from '../lib/native-replay';

const ROOT = join(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-replay-host');

if (process.platform !== 'darwin') {
	throw new Error('the replay host test is macOS only for now');
}

const replay = await buildNativeReplay();
const dawn = await prepareDawn('macos');
mkdirSync(OUT, { recursive: true });
const binary = join(OUT, 'replay-host');

const command = [
	'clang++',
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
	dawn.include_dir,
	join(ROOT, 'native/host/platform.cpp'),
	join(ROOT, 'native/host/image_decode.cpp'),
	join(ROOT, 'platforms/macos/headless_platform.cpp'),
	join(ROOT, 'native/host/webgpu/webgpu_bridge.cpp'),
	join(ROOT, 'native/host/webgpu/window_surface.cpp'),
	join(ROOT, 'native/host/webgpu/shader_store.cpp'),
	join(ROOT, 'native/host/webgpu/replay_bridge.cpp'),
	join(ROOT, 'tests/native/replay_host.cpp'),
	replay.library,
	dawn.library,
	`-Wl,-rpath,${dirname(dawn.library)}`,
	'-framework',
	'Metal',
	'-framework',
	'Foundation',
	'-framework',
	'QuartzCore',
	'-framework',
	'CoreGraphics',
	'-framework',
	'ImageIO',
	'-framework',
	'IOSurface',
	'-framework',
	'CoreVideo',
	'-framework',
	'IOKit',
	'-o',
	binary,
];

await run(command);
await run([binary]);
