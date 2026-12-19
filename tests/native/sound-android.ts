// Checks the Android host's sound output and file decoder on a connected device or emulator, with no
// app. Run from the repository root:
//   bun tests/native/sound-android.ts --serial <device> [file ...]
//
// The device decodes every sample sound, and Chrome decodes the same files with decodeAudioData. The
// add-on's own code then finds the part of each that holds sound. The two parts must have the same
// length within one sample, and their difference must lie far under the sound's own level. The same
// comparison must fail when the device's sound comes one sample late, and when its channels swap.
// Files on the command line are compared too, but only reported. The program also opens, stops and
// reopens the output, and refuses bytes that hold no sound.

import { mkdirSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gaplessBounds, mp3Gapless, soundBounds } from '../../packages/sound/src/bounds.ts';
import { androidToolchain, run } from '../../tools/build-native.ts';
import { androidAdb } from '../../tools/lib/android-device.ts';
import { androidDawnOutputDir } from '../../tools/lib/native-dawn.ts';
import { samplesDir } from '../../tools/lib/samples.ts';
import { chromeDecode, type Decoded } from './sound-chrome.ts';

const ROOT = resolve(import.meta.dir, '../..');
const OUT = join(ROOT, 'target/native-sound');
const FOLDER = '/data/local/tmp/null3d-sound';
/** The least that the difference of two decodes lies under the sound's own level, in decibels. */
const LEAST_UNDER = 50;

const args = process.argv.slice(2);
const at = args.indexOf('--serial');
const serial = at < 0 ? process.env.ANDROID_SERIAL : args[at + 1];
const extra = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
const device = androidAdb(serial);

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
		...['-laaudio', '-lmediandk', '-o', program],
	]);
	device.shell(`rm -rf ${FOLDER} && mkdir -p ${FOLDER}`);
	device.adb(['push', program, `${FOLDER}/program`]);
	device.shell(`chmod 755 ${FOLDER}/program`);
}

/** Decodes a file on the device. */
async function deviceDecode(path: string): Promise<Decoded & { ms: number }> {
	device.adb(['push', path, `${FOLDER}/file`]);
	const start = performance.now();
	const said = device.shell(`${FOLDER}/program decode ${FOLDER}/file ${FOLDER}/samples`);
	const ms = performance.now() - start;
	const facts = JSON.parse(said) as { rate: number; channels: number; samples: number };
	const local = join(OUT, 'samples.f32');
	device.adb(['pull', `${FOLDER}/samples`, local]);
	const all = new Float32Array(await Bun.file(local).arrayBuffer());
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

const power = (samples: Float32Array): number =>
	samples.reduce((sum, value) => sum + value * value, 0) / samples.length;

/** How far the worst channel's difference lies under that channel's own level, in decibels. */
function under(
	reference: readonly Float32Array[],
	found: readonly Float32Array[],
	late = 0,
): number {
	return Math.min(
		...reference.map((channel, c) => {
			const other = found[c] as Float32Array;
			const difference = channel.slice(late, -1).map((v, i) => v - (other[i] ?? 0));
			return 10 * Math.log10(power(channel) / Math.max(power(difference), 1e-20));
		}),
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
const paths = [...mp3s, ...extra.map((path) => resolve(path))];
const files = await Promise.all(paths.map((path) => Bun.file(path).bytes()));
const references = await chromeDecode(files);

const problems: string[] = [];
for (const [i, path] of paths.entries()) {
	const bytes = files[i] as Uint8Array;
	const found = await deviceDecode(path);
	const [chrome, phone] = [soundOf(references[i] as Decoded, bytes), soundOf(found, bytes)];
	const lengths = [chrome, phone].map((channels) => channels[0]?.length ?? 0) as [number, number];
	const level = under(chrome, phone);
	const passes = Math.abs(lengths[0] - lengths[1]) <= 1 && level >= LEAST_UNDER;
	console.log(
		`${basename(path)}: ${found.channels.length} channels at ${found.rate} Hz, ${lengths[1]} samples of sound (Chrome ${lengths[0]}), the difference ${level.toFixed(1)} dB under the sound, in ${found.ms.toFixed(0)} ms`,
	);
	if (i >= mp3s.length) continue;
	if (!passes) problems.push(`${basename(path)} differs from Chrome's decode`);
	if (under(chrome, phone, 1) >= LEAST_UNDER)
		problems.push(`${basename(path)} passes one sample late`);
	if (phone.length === 2 && under(chrome, phone.toReversed()) >= LEAST_UNDER)
		problems.push(`${basename(path)} passes with its channels swapped`);
}
device.adb(['push', mp3s[0] as string, `${FOLDER}/file`]);
device.shell(`${FOLDER}/program refuse ${FOLDER}/file`);
console.log(
	`the output opened and closed 20 times: ${device.shell(`${FOLDER}/program output`).trim()}`,
);
device.shell(`rm -rf ${FOLDER}`);
if (problems.length > 0) throw new Error(problems.join('\n'));
console.log(`the phone decodes ${mp3s.length} sample sounds as Chrome does`);
