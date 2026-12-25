// Builds the shared native host with JavaScriptCore and runs the host script test. Run from the
// repository root:
//   bun tools/native/build-host.ts
//
// The host build is macOS for now. The CI native-host job runs this script; other platforms join
// it in A1.

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import null3d from '../../packages/vite-plugin/src/index.ts';
import { checkDecoderParity } from '../../tests/native/decoders.ts';
import { buildNative, run } from '../build-native';
import { prepareDawn } from '../lib/native-dawn.ts';
import { buildNativeDecoders } from '../lib/native-decoders.ts';
import { buildNativeReplay } from '../lib/native-replay.ts';
import { EAR_FILE_FLAG, MIXER_SOURCES } from '../lib/native-sound.ts';
import { sourceResolve } from '../lib/source-condition.ts';

const ROOT = join(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-host');

if (process.platform !== 'darwin') {
	throw new Error('the native host build is macOS only for now');
}

/** The call count that NULL3D_FUNCTIONS in null3d.h names. */
async function coreCallCount(): Promise<number> {
	const path = join(ROOT, 'crates/null3d-native/include/null3d.h');
	const header = await Bun.file(path).text();
	const marker = '#define NULL3D_FUNCTIONS(X)';
	const start = header.indexOf(marker);
	if (start === -1) throw new Error(`${path} lacks ${marker}`);
	const lines: string[] = [];
	for (const line of header.slice(start).split('\n')) {
		lines.push(line);
		if (!line.trimEnd().endsWith('\\')) break;
	}
	const names = [...lines.join('\n').matchAll(/\bX\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g)].map(
		([, name]) => name,
	);
	if (names.length === 0 || new Set(names).size !== names.length) {
		throw new Error(`${path} has a missing or duplicate NULL3D_FUNCTIONS entry`);
	}
	return names.length;
}

/**
 * Builds the game whose player leaves during a level plan, with the engine's own page, loader, worker
 * and planner, and returns its folder. The game opens no scene, so the build needs no shaders.
 */
async function buildClosingGame(): Promise<string> {
	const game = join(ROOT, 'tests/native/closing');
	const out = join(OUT, 'closing');
	const engine = { find: /^@null3d\/engine$/, replacement: join(game, 'engine.ts') };
	await build({
		root: game,
		configFile: false,
		logLevel: 'warn',
		publicDir: false,
		resolve: { ...sourceResolve, alias: [engine] },
		plugins: [null3d({ native: { sketch: 'sketch.ts' } })],
		build: {
			outDir: out,
			emptyOutDir: true,
			minify: false,
			rollupOptions: { output: { codeSplitting: false } },
		},
	});
	return out;
}

const expectedCalls = await coreCallCount();
const native = await buildNative();
const decoders = await buildNativeDecoders();
const replay = await buildNativeReplay();
const dawn = await prepareDawn('macos');
mkdirSync(OUT, { recursive: true });
const binary = join(OUT, 'null3d-host');

const compiler = [native.cxx, '-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-pthread'];
// What the graphics library and the macOS test platform need from the system.
const FRAMEWORKS = [
	'Foundation',
	'Metal',
	'ImageIO',
	'QuartzCore',
	'CoreGraphics',
	'IOSurface',
	'CoreVideo',
	'IOKit',
].flatMap((name) => ['-framework', name]);
const command = [
	...compiler,
	`-DNULL3D_EXPECTED_CORE_CALLS=${expectedCalls}`,
	'-DNULL3D_HOST_TEST_FAILURE',
	'-I',
	join(ROOT, 'native/host'),
	'-I',
	join(ROOT, 'platforms/macos'),
	'-I',
	dawn.include_dir,
	'-I',
	join(ROOT, 'crates/null3d-native/include'),
	join(ROOT, 'native/host/memory_bridge.cpp'),
	join(ROOT, 'native/host/text.cpp'),
	join(ROOT, 'native/host/js_util.cpp'),
	join(ROOT, 'native/host/platform.cpp'),
	join(ROOT, 'native/host/event_loop.cpp'),
	join(ROOT, 'native/host/host_hooks.cpp'),
	join(ROOT, 'native/host/blob_urls.cpp'),
	join(ROOT, 'native/host/close_log.cpp'),
	join(ROOT, 'native/host/decoder_hooks.cpp'),
	join(ROOT, 'native/host/image_decode.cpp'),
	EAR_FILE_FLAG,
	...MIXER_SOURCES,
	join(ROOT, 'native/host/app_sound.cpp'),
	join(ROOT, 'native/host/save_files.cpp'),
	join(ROOT, 'native/host/save_hooks.cpp'),
	join(ROOT, 'native/host/sound_hooks.cpp'),
	join(ROOT, 'native/host/structured_clone.cpp'),
	join(ROOT, 'native/host/web_storage.cpp'),
	join(ROOT, 'native/host/worker.cpp'),
	join(ROOT, 'native/host/webgpu/webgpu_bridge.cpp'),
	join(ROOT, 'native/host/webgpu/window_surface.cpp'),
	join(ROOT, 'native/host/webgpu/shader_store.cpp'),
	join(ROOT, 'native/host/webgpu/replay_bridge.cpp'),
	join(ROOT, 'native/host/webgpu/webgpu_js.cpp'),
	join(ROOT, 'native/host/label_snapshot.cpp'),
	join(ROOT, 'native/host/host.cpp'),
	join(ROOT, 'native/host/jsc_glue.cpp'),
	...decoders.objects,
	join(ROOT, 'platforms/macos/headless_platform.cpp'),
	join(ROOT, 'tests/native/host.cpp'),
	native.path,
	replay.library,
	dawn.library,
	`-Wl,-rpath,${dirname(native.path)}`,
	'-lz',
	'-framework',
	'JavaScriptCore',
	...FRAMEWORKS,
	'-o',
	binary,
];

// The rules for the window and for the store of compiled shaders need no GPU, so each runs as a
// program of its own. A third one lets the store serve the real graphics library.
const platform = ['platform', 'image_decode'].map((name) => join(ROOT, `native/host/${name}.cpp`));
const programs: [test: string, sources: string[], link: string[]][] = [
	['adapter-policy', [], []],
	['window', ['window_surface'], []],
	['shader-store', ['shader_store'], []],
	[
		'shader-store-dawn',
		['shader_store', 'window_surface', 'webgpu_bridge'],
		[
			...platform,
			join(ROOT, 'platforms/macos/headless_platform.cpp'),
			dawn.library,
			`-Wl,-rpath,${dirname(dawn.library)}`,
			...FRAMEWORKS,
		],
	],
];
for (const [test, sources, link] of programs) {
	const check = join(OUT, test);
	await run([
		...compiler,
		'-I',
		join(ROOT, 'native/host'),
		'-I',
		join(ROOT, 'platforms/android/lib/src/main/cpp'),
		'-I',
		join(ROOT, 'platforms/macos'),
		'-I',
		dawn.include_dir,
		...sources.map((source) => join(ROOT, `native/host/webgpu/${source}.cpp`)),
		join(ROOT, `tests/native/${test}.cpp`),
		...link,
		'-o',
		check,
	]);
	await run([check]);
}
const webStorageCheck = join(OUT, 'web-storage');
await run([
	...compiler,
	'-I',
	join(ROOT, 'native/host'),
	join(ROOT, 'native/host/web_storage.cpp'),
	join(ROOT, 'tests/native/web-storage.cpp'),
	'-o',
	webStorageCheck,
]);
await run([webStorageCheck]);
await run(command);
await run([binary, join(ROOT, 'tests/native/host.js')]);
await run([binary, '--closing', await buildClosingGame()]);
if (decoders.cli === undefined) throw new Error('the host decoder build wrote no test driver');
const checks = await checkDecoderParity(decoders.cli);
console.log(`native meshopt and Basis: ${checks} checks match WebAssembly`);
