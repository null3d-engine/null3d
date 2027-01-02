// The sound check on a phone (.dev/native-port.md, "When sound counts"): the live app plays the sound
// scene for a minute, and this tool reads what the audio callback took in each second.
//
//   bun tests/native/sound-phone.ts files <folder>
//       writes the scene's sound files for the app's build
//   bun tests/native/sound-phone.ts run --serial <device> [--silent] --app <apk> [--evidence <file>]
//       plays on a connected device or emulator
//   bun tests/native/sound-phone.ts cloud --device <name> --os <version> [--silent] --app <apk> [--evidence <file>]
//       plays on a cloud phone
//
// The app holds tests/pages/sketches/native-sound-sketch.ts. With --silent the app plays only its
// non-positional rain loop at level zero, with no sound from a place; the check must refuse it for
// silence and for nothing else. A passing run is also read again with one fault at a time added to
// its readings, and each copy must fail.

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { phoneService } from '../../bench/native-h2/runner/lib/phone-service.mjs';
import { buildStamp, sha256 } from '../../bench/native-h2/runner/lib/util.mjs';
import { androidAdb } from '../../tools/lib/android-device.ts';
import { samplesDir } from '../../tools/lib/samples.ts';
import { checkRules, FAILURES, phoneProblems, readingsOf } from './sound-rules.ts';
import { SCENE_HOST, sceneFiles } from './sound-scene.ts';

const ROOT = resolve(import.meta.dir, '../..');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.SoundActivity`;
/** The longest wait for the readings of a run, in seconds. */
const LONGEST_WAIT = 300;
/** The lines that the evidence keeps. */
const NOTES = /NULL3D_SOUND|null3D sound:|FATAL EXCEPTION|\[error\]/;

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	return at < 0 ? undefined : args[at + 1];
};
const needed = (name: string): string => {
	const value = option(name);
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const silent = args.includes('--silent');

/** Writes the scene's files and the rain that plays under it. */
function writeFiles(folder: string): void {
	mkdirSync(folder, { recursive: true });
	for (const [address, bytes] of sceneFiles())
		writeFileSync(join(folder, address.slice(SCENE_HOST.length)), bytes);
	copyFileSync(join(samplesDir(ROOT), 'sources/sound/rain/rain.mp3'), join(folder, 'rain.mp3'));
}

/** Waits for a log to hold the end of the run. `read` gives the log so far. */
async function waitForEnd(read: () => Promise<string>): Promise<string> {
	const deadline = Date.now() + LONGEST_WAIT * 1000;
	for (;;) {
		const log = await read();
		if (log.includes('NULL3D_SOUND_END')) return log;
		const failure = log.split('\n').find((line) => FAILURES.test(line));
		if (failure !== undefined) throw new Error(`the app failed: ${failure}`);
		if (Date.now() > deadline)
			throw new Error(`the app did not play to its end: ${readingsOf(log).length} readings`);
		await Bun.sleep(2000);
	}
}

/** Plays on a connected device. */
async function playHere(apk: string): Promise<{ log: string; device: object }> {
	const { adb, shell } = androidAdb(option('--serial') ?? process.env.ANDROID_SERIAL);
	const property = (name: string) => shell(`getprop ${name}`).trim();
	shell(`am force-stop ${PACKAGE}`, true);
	adb(['install', '-r', apk]);
	adb(['logcat', '-c']);
	shell(`am start -W -n ${ACTIVITY}${silent ? ' --ez silent true' : ''}`);
	try {
		const log = await waitForEnd(async () =>
			adb(['logcat', '-d', '-s', 'Null3DSound:V', 'null3d:V', 'AndroidRuntime:E']),
		);
		return {
			log,
			device: { model: property('ro.product.model'), api: property('ro.build.version.sdk') },
		};
	} finally {
		shell(`am force-stop ${PACKAGE}`, true);
	}
}

/** Plays on a cloud phone. The account's name and key never reach a message or a file. */
async function playInCloud(apk: string): Promise<{ log: string; device: object }> {
	const service = phoneService();
	service.closeOnStop();
	const phone = { device: needed('--device'), osVersion: needed('--os') };
	const bytes = readFileSync(apk);
	const appUrl = await service.upload({ record: { path: apk, sha256: sha256(bytes) }, bytes });
	const session = await service.open(appUrl, phone, {
		build: `sound-${buildStamp()}`,
		session: `${phone.device} sound${silent ? ' silent' : ''}`,
	});
	let passed = false;
	try {
		await session.open(ACTIVITY, silent ? [['z', 'silent', 'true']] : []);
		// Each read gives the lines since the last one.
		let log = '';
		await waitForEnd(async () => {
			log += `${await session.readLog()}\n`;
			return log;
		});
		passed = true;
		return { log: service.redact(log), device: { model: phone.device, android: phone.osVersion } };
	} finally {
		const fault = await service.end(session.id);
		if (fault) service.log(`WARNING  ${fault}`);
		await service.mark(session.id, passed);
	}
}

const [mode] = args;
if (mode === 'files') {
	writeFiles(resolve(args[1] ?? 'target/native/sound-files'));
} else if (mode === 'run' || mode === 'cloud') {
	const apk = resolve(needed('--app'));
	const { log, device } = await (mode === 'run' ? playHere(apk) : playInCloud(apk));
	const readings = readingsOf(log);
	const problems = phoneProblems(readings, log, silent);
	const refused = problems.length === 0 && !silent ? checkRules(readings, log) : [];
	const most = Math.max(...readings.map((one) => one.silentFrames / one.frames));
	console.log(
		`${JSON.stringify(device)}: ${readings.length} readings, peak ${Math.max(...readings.map((one) => one.peak)).toFixed(3)}, at most ${(most * 100).toFixed(2)}% silent in a second, underruns ${readings[0]?.underruns} at the first second and ${readings.at(-1)?.underruns} at the end`,
	);
	const evidence = option('--evidence');
	if (evidence !== undefined) {
		const bytes = readFileSync(apk);
		writeFileSync(
			resolve(evidence),
			`${JSON.stringify(
				{
					at: new Date().toISOString(),
					device,
					apk: { name: basename(apk), sha256: sha256(bytes) },
					control: silent ? 'only the non-positional rain loop at level zero' : null,
					passes: problems.length === 0,
					problems,
					refusedFaults: refused,
					readings,
					log: log.split('\n').filter((line) => NOTES.test(line) && !/NULL3D_SOUND \{/.test(line)),
				},
				null,
				'\t',
			)}\n`,
		);
	}
	if (problems.length > 0) throw new Error(problems.join('\n'));
	console.log(silent ? 'the check refuses the silent control' : 'the phone plays the scene');
} else {
	throw new Error('usage: sound-phone.ts files <folder> | run … | cloud …');
}
