// Compares the engine core's two bindings: the WebAssembly build that pages run, and the native
// library that apps call through null3d.h. Run from the repository root, after a build of the
// WebAssembly files:
//   bun run test:native                      compare on this computer
//   bun run test:native --android <serial>   also compare on an Android device or emulator
//   bun run test:native --android build      also build the Android player, with no device
//
// The recorder (recorder.ts) saves what TypeScript and the WebAssembly core do to each other, in
// real sketches (sketches.ts) and in a script that calls each function (tour.ts). A C++ program
// (play.cpp) makes the same calls on the native library, with no job worker and with several. Every
// result, error and byte must be equal. The test fails too when no recording had a function work.
//
// The native library is built with web-math, the web build's mathematics, so exact bits compare.
// Shipped libraries use the system's mathematics, whose last digits can differ in uploaded float
// bytes. This test does not measure a shipped library.
//
// The sound add-on's Rust code is in the native library too, and sound.ts compares its two builds.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { GpuPath } from '../../packages/engine/src/shared/tier';
import { buildNative, type NativeLibrary, run } from '../../tools/build-native';
import { webCore } from './core';
import { Recorder } from './recorder';
import { DEVICES, runExample } from './sketches';
import { checkSound } from './sound';
import { LIMIT_MIB, limitTour, tour, workerTour } from './tour';

const FOLDER = join(import.meta.dir, '../../target/native-parity');

/** The job worker counts that the player serves. */
const WORKERS = [0, 4];

/** The examples that record, each on its way to draw. Each uses other parts of the engine. */
const EXAMPLES: readonly (readonly [string, keyof typeof DEVICES])[] = [
	['objects', 'webgl2'],
	['objects', 'webgpu'],
	['objects', 'webgpu direct'],
	['large-world', 'webgpu direct'],
	['particles', 'webgpu'],
	['math', 'webgl2'],
	['morph-flowers', 'webgpu'],
	['subsurface', 'webgl2'],
];

const FRAMES = 4;

/** Where the player puts its files on an Android device. */
const DEVICE_FOLDER = '/data/local/tmp/null3d-native';

type Record = (recorder: Recorder, memory: WebAssembly.Memory) => void | Promise<void>;

/** Makes every recording, and returns the files. Throws where a function worked in none. */
async function record(): Promise<string[]> {
	mkdirSync(FOLDER, { recursive: true });
	const worked = new Set<string>();
	let names: string[] = [];
	const files: string[] = [];
	const printed = new Set<string>();
	const make = async (name: string, gpuPath: GpuPath, act: Record, maximumMiB = 0) => {
		const core = await webCore(name, gpuPath, maximumMiB);
		if (!printed.has(core.wasmPath)) {
			printed.add(core.wasmPath);
			console.log(
				`web core ${core.build}: ${core.wasmPath} sha256 ${core.sha256} stamp ${core.stamp} isThreadedBuild ${core.threaded}`,
			);
		}
		names = core.names;
		const recorder = new Recorder(core.glue, core.memory, names, core);
		await act(recorder, core.memory);
		const path = join(FOLDER, `${name}.n3d`);
		await Bun.write(path, recorder.finish());
		files.push(path);
		for (const call of recorder.succeeded) worked.add(call);
	};
	await make('tour-webgl2', 'webgl2', (recorder) => tour(recorder, 'webgl2'));
	await make('tour-webgpu', 'webgpu', (recorder) => tour(recorder, 'webgpu'));
	await make('workers', 'webgl2', workerTour, LIMIT_MIB);
	for (const [example, device] of EXAMPLES) {
		const gpuPath: GpuPath = device === 'webgl2' ? 'webgl2' : 'webgpu';
		await make(`${example}-${device.replaceAll(' ', '-')}`, gpuPath, (recorder, memory) =>
			runExample(recorder, memory, example, DEVICES[device] as (typeof DEVICES)[string], FRAMES),
		);
	}
	await make('limit', 'webgl2', limitTour, LIMIT_MIB);
	const idle = names.filter((name) => !worked.has(name));
	if (idle.length > 0)
		throw new Error(`no recording has these functions work, so nothing compares them: ${idle}`);
	console.log(`recorded all ${names.length} functions in ${files.length} recordings`);
	return files;
}

/** Compiles the player for the system of `library`, from the published header alone. */
async function buildPlayer(library: NativeLibrary, name: string, flags: string[]): Promise<string> {
	const player = join(FOLDER, name);
	// The host library's soname is its file name, so a Linux program finds it beside it only through
	// the path that links it here.
	const local = process.platform === 'linux' && !library.target.endsWith('-android');
	const search = local ? [`-Wl,-rpath,${dirname(library.path)}`] : [];
	await run([
		library.cxx,
		...['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror'],
		'-Icrates/null3d-native/include',
		'tests/native/play.cpp',
		library.path,
		...flags,
		...search,
		...['-o', player],
	]);
	return player;
}

/**
 * Plays every recording with each count of job workers, and throws at the end where any failed, so
 * one run shows every difference.
 */
async function each(play: (workers: number, file: string) => Promise<void>, files: string[]) {
	let failed = 0;
	for (const workers of WORKERS)
		for (const file of files) await play(workers, file).catch(() => failed++);
	if (failed > 0) throw new Error(`the native core differs in ${failed} plays`);
}

/** Plays the recordings on an Android device, which needs the player, the library and the files. */
async function playOnAndroid(serial: string, player: string, library: string, files: string[]) {
	const adb = (...words: string[]) => run(['adb', '-s', serial, ...words]);
	await adb('shell', `rm -rf ${DEVICE_FOLDER} && mkdir -p ${DEVICE_FOLDER}`);
	try {
		await adb('push', player, library, ...files, DEVICE_FOLDER);
		const play = `cd ${DEVICE_FOLDER} && LD_LIBRARY_PATH=. ./${basename(player)}`;
		await each((workers, file) => adb('shell', `${play} ${workers} ${basename(file)}`), files);
	} finally {
		await adb('shell', `rm -rf ${DEVICE_FOLDER}`);
	}
}

const at = process.argv.indexOf('--android');
const android = at < 0 ? undefined : process.argv[at + 1];
if (at >= 0 && !android) throw new Error('--android needs a device serial, or the word build');
/** Prints where a native library came from, with the hash of the file that the test loads. */
function printNative(role: string, library: NativeLibrary): void {
	const digest = createHash('sha256').update(readFileSync(library.path)).digest('hex');
	console.log(`${role} core: ${library.path} sha256 ${digest} target ${library.target}`);
}

const files = await record();
const library = await buildNative({ webMath: true });
printNative('native', library);
const player = await buildPlayer(library, 'play', ['-pthread']);
const localEnv: { [name: string]: string } | undefined =
	process.platform === 'linux' ? { LD_LIBRARY_PATH: dirname(library.path) } : undefined;
await each((workers, file) => run([player, `${workers}`, file], localEnv), files);
if (android) {
	const other = await buildNative({ webMath: true, android: true });
	printNative('native Android', other);
	const name = await buildPlayer(other, 'play-android', ['-static-libstdc++']);
	if (android !== 'build') await playOnAndroid(android, name, other.path, files);
}
await checkSound();
// The sketches leave waits behind that would keep the process alive.
process.exit(0);
