// Checks the Android host's sound output and file decoder on a connected device or emulator, with no
// app. Run from the repository root:
//   bun --conditions=null3d-source tests/native/sound-android.ts --serial <device> [file ...]
//
// The device decodes every sample sound, and Chrome decodes the same files with decodeAudioData. The
// add-on's own code then finds the part of each that holds sound. The two parts must match by the rule
// of sound-decode.ts, and each broken copy that the rule names must fail it. Every sample sound is
// compared a second time without its encoder's header, and then whole, because such a file keeps the
// decoder's own delay in Chrome. Files on the command line are compared too, but only reported. The
// program also opens, stops and reopens the output, and refuses bytes that hold no sound.
//
// The device then replays the scenes of sound.ts on the Android library. Its Rust code must give the
// computer's values bit for bit, and its mixer's sound must hold Chrome's levels by the same rule.

import { mkdirSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gaplessBounds, mp3Gapless, soundBounds } from '../../packages/sound/src/bounds.ts';
import { androidToolchain, buildNative, run } from '../../tools/build-native.ts';
import { androidAdb } from '../../tools/lib/android-device.ts';
import { androidDawnOutputDir } from '../../tools/lib/native-dawn.ts';
import { EAR_FILE_FLAG, MIXER_SOURCES } from '../../tools/lib/native-sound.ts';
import { samplesDir } from '../../tools/lib/samples.ts';
import { compareCores, PANNINGS, readReference } from './sound.ts';
import { chromeDecode, type Decoded } from './sound-chrome.ts';
import { brokenDecodes, matchDecodes, withoutHeader } from './sound-decode.ts';
import { type NativeSound, nativeSound, webSoundCore } from './sound-library.ts';
import { nativeRender } from './sound-native.ts';
import { Calls, recordCore, recordMixer } from './sound-replay.ts';
import { blockLevels, compareLevels, MOST_APART, type ScenePanning } from './sound-scene.ts';

const ROOT = resolve(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-sound');
const FOLDER = '/data/local/tmp/null3d-sound';

const args = process.argv.slice(2);
const at = args.indexOf('--serial');
const serial = at < 0 ? process.env.ANDROID_SERIAL : args[at + 1];
const extra = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
const device = androidAdb(serial);

/** Runs a program on the device and reads the JSON line of its answer. Prints every other line. */
function askProgram<T>(command: string): T {
	const lines = device
		.shell(command)
		.split('\n')
		.filter((line) => line.trim() !== '');
	const answer = lines.find((line) => line.startsWith('{'));
	for (const line of lines) if (line !== answer) console.log(`the device also wrote: ${line}`);
	if (answer === undefined) throw new Error(`the device gave no answer to ${command}`);
	return JSON.parse(answer) as T;
}

/** Builds the program for the device and puts it there. */
async function pushProgram(): Promise<void> {
	mkdirSync(OUT, { recursive: true });
	const cpp = 'platforms/android/lib/src/main/cpp';
	const program = join(OUT, 'sound-android');
	await run([
		androidToolchain().cxx,
		...['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-static-libstdc++'],
		...['-Inative/host', `-I${cpp}`, `-I${join(androidDawnOutputDir('arm64-v8a'), 'include')}`],
		...['tests/native/sound-android.cpp', `${cpp}/android_audio.cpp`],
		'native/host/audio_decode.cpp',
		...['-laaudio', '-lmediandk', '-o', program],
	]);
	device.shell(`rm -rf ${FOLDER} && mkdir -p ${FOLDER}`);
	device.adb(['push', program, `${FOLDER}/program`]);
	device.shell(`chmod 755 ${FOLDER}/program`);
}

/** Makes recorded calls on the device, and returns what its program says of them. */
type Replay = <T>(mode: string, calls: Calls, out?: string) => Promise<T>;

/** Replays the scenes of the sound checks on the Android library. */
async function checkLibrary(): Promise<void> {
	const library = await buildNative({ android: true });
	const program = join(OUT, 'sound-replay');
	await run([
		library.cxx,
		...['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-static-libstdc++'],
		...['-Inative/host', EAR_FILE_FLAG, 'tests/native/sound-replay.cpp', ...MIXER_SOURCES],
		...[library.path, '-o', program],
	]);
	for (const file of [program, library.path]) device.adb(['push', file, FOLDER]);
	device.shell(`chmod 755 ${FOLDER}/sound-replay`);
	const replay: Replay = async <T>(mode: string, calls: Calls, out = ''): Promise<T> => {
		const local = join(OUT, 'calls');
		await Bun.write(local, calls.bytes());
		device.adb(['push', local, `${FOLDER}/calls`]);
		return askProgram<T>(
			`LD_LIBRARY_PATH=${FOLDER} ${FOLDER}/sound-replay ${mode} ${FOLDER}/calls ${out}`,
		);
	};

	const native = await nativeSound();
	const web = await webSoundCore();
	const core = async (nudge: boolean) => {
		const calls = new Calls();
		const { unequal } = compareCores(web, recordCore(native.core, calls, nudge));
		if (unequal > 0) throw new Error("this computer's two builds of the Rust code differ");
		return replay<{ blocks: number; unequal: number }>('core', calls);
	};
	const same = await core(false);
	if (same.blocks === 0 || same.unequal > 0)
		throw new Error(`the Android library differs in ${same.unequal} of ${same.blocks} blocks`);
	const nudged = await core(true);
	if (nudged.unequal === 0) throw new Error('the replay misses a level that differs by a bit');
	console.log(
		`the sound's Rust code on the device: ${same.blocks} blocks are equal bit for bit, and one changed level is found in ${nudged.unequal}`,
	);

	for (const panning of PANNINGS) await checkScene(replay, native.mixer, panning);
}

/** Replays the scene of the mixed sound with one way of panning, and compares it with Chrome's. */
async function checkScene(
	replay: Replay,
	mixer: NativeSound['mixer'],
	panning: ScenePanning,
): Promise<void> {
	const calls = new Calls();
	const here = (await nativeRender(recordMixer(mixer, calls), panning)).samples;
	const said = await replay<{ answers: number; unequal: number }>(
		'mixer',
		calls,
		`${FOLDER}/samples`,
	);
	if (said.answers === 0 || said.unequal > 0)
		throw new Error(`the mixer gives ${said.unequal} other answers on the device`);
	const samples = await pullSamples();
	if (samples.length !== here.length) throw new Error('the device gave another length of sound');
	const { levels: all, chrome } = await readReference();
	const levels = all[panning];
	const found = compareLevels(levels, blockLevels(samples));
	if (found.apart > 0)
		throw new Error(`${found.apart} blocks of the device's sound are over ${MOST_APART} dB apart`);
	if (compareLevels(levels, blockLevels(samples.map((_, i) => samples[i ^ 1] ?? 0))).apart === 0)
		throw new Error("the device's sound passes with its channels swapped");
	const apart = samples.reduce((most, v, i) => Math.max(most, Math.abs(v - (here[i] ?? 0))), 0);
	console.log(
		`the mixed sound on the device, ${panning} panning: ${found.compared} blocks are within ${MOST_APART} dB of Chrome ${chrome}; the worst is ${found.worst.toFixed(3)} dB at ${found.worstAt}. A sample differs from this computer's by ${apart.toExponential(1)} at most`,
	);
}

/** Takes the samples that the program wrote. */
async function pullSamples(): Promise<Float32Array> {
	const local = join(OUT, 'samples.f32');
	device.adb(['pull', `${FOLDER}/samples`, local]);
	return new Float32Array(await Bun.file(local).arrayBuffer());
}

/** Decodes a file on the device. */
async function deviceDecode(path: string): Promise<Decoded & { ms: number }> {
	device.adb(['push', path, `${FOLDER}/file`]);
	const start = performance.now();
	const facts = askProgram<{ rate: number; channels: number; samples: number }>(
		`${FOLDER}/program decode ${FOLDER}/file ${FOLDER}/samples`,
	);
	const ms = performance.now() - start;
	const all = await pullSamples();
	if (all.length !== facts.samples) throw new Error(`${path} lost samples on its way`);
	const channels = Array.from({ length: facts.channels }, (_, c) =>
		all.filter((_, i) => i % facts.channels === c),
	);
	return { rate: facts.rate, channels, ms };
}

/** The part of each channel that the add-on plays. */
function soundOf(decoded: Decoded, bytes: Uint8Array): Float32Array[] {
	const length = decoded.channels[0]?.length ?? 0;
	const header = mp3Gapless(bytes.slice().buffer as ArrayBuffer);
	const { start, end } =
		(header && gaplessBounds(header, length, decoded.rate)) ??
		soundBounds(decoded.channels, decoded.rate);
	return decoded.channels.map((channel) =>
		channel.subarray(Math.round(start * decoded.rate), Math.round(end * decoded.rate)),
	);
}

await pushProgram();
const samples = join(samplesDir(ROOT), 'sources/sound');
const mp3s = readdirSync(samples, { recursive: true })
	.map(String)
	.filter((name) => name.endsWith('.mp3'))
	.sort()
	.map((name) => join(samples, name));
if (mp3s.length === 0) throw new Error('no sample sounds: run bun run samples:fetch first');
mkdirSync(OUT, { recursive: true });
const bare: string[] = [];
for (const path of mp3s) {
	const file = join(OUT, `no-header-${basename(path)}`);
	await Bun.write(file, withoutHeader(await Bun.file(path).bytes()));
	bare.push(file);
}
const paths = [...mp3s, ...bare, ...extra.map((path) => resolve(path))];
const files = await Promise.all(paths.map((path) => Bun.file(path).bytes()));
const references = await chromeDecode(files);

const problems: string[] = [];
for (const [i, path] of paths.entries()) {
	const bytes = files[i] as Uint8Array;
	const found = await deviceDecode(path);
	const whole = bare.includes(path);
	const [chrome, phone] = [references[i] as Decoded, found].map((decoded) =>
		whole ? decoded.channels : soundOf(decoded, bytes),
	) as [readonly Float32Array[], readonly Float32Array[]];
	const { passes, decibels, lengths } = matchDecodes(chrome, phone);
	console.log(
		`${basename(path)}: ${phone.length} channels at ${found.rate} Hz, ${lengths[1]} samples of sound (Chrome ${lengths[0]}), the difference holds ${decibels.toFixed(1)} dB of full scale, in ${found.ms.toFixed(0)} ms`,
	);
	if (i >= mp3s.length + bare.length) continue;
	if (!passes) problems.push(`${basename(path)} differs from Chrome's decode`);
	for (const [what, copy] of brokenDecodes(phone))
		if (matchDecodes(chrome, copy).passes) problems.push(`${basename(path)} passes ${what}`);
}
device.adb(['push', mp3s[0] as string, `${FOLDER}/file`]);
device.shell(`${FOLDER}/program refuse ${FOLDER}/file`);
console.log(
	`the output opened and closed 20 times: ${device.shell(`${FOLDER}/program output`).trim()}`,
);
await checkLibrary();
device.shell(`rm -rf ${FOLDER}`);
if (problems.length > 0) throw new Error(problems.join('\n'));
console.log(
	`the phone decodes ${mp3s.length} sample sounds as Chrome does, with their headers and without`,
);
