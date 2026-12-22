// The sound check on a phone (.dev/native-port.md, "When sound counts"): the live app plays the sound
// scene for a minute, and this tool reads what the audio callback took in each second.
//
//   bun tests/native/sound-phone.ts files <folder>
//       writes the scene's sound files for the app's build
//   bun tests/native/sound-phone.ts run --serial <device> [--silent] --app <apk> [--evidence <file>]
//       plays on a connected device or emulator
//   bun tests/native/sound-phone.ts cloud --device <name> --os <version> [--silent] --app <apk> [--evidence <file>]
//       plays on a BrowserStack App Automate phone
//
// The app holds tests/pages/sketches/native-sound-sketch.ts. With --silent the app plays every sound at
// level zero, and the check must refuse it for silence and for nothing else. A passing run is also read
// again with one fault at a time added to its readings, and each copy must fail.

import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
	fetchPlan,
	findSessionByBuild,
	HUB_URL,
	markSession,
	uploadApp,
} from '../../bench/native-h2/runner/lib/api.mjs';
import { appiumClient } from '../../bench/native-h2/runner/lib/appium.mjs';
import {
	authHeaders,
	makeRedactor,
	readCredentials,
} from '../../bench/native-h2/runner/lib/credentials.mjs';
import { appCapabilities } from '../../bench/native-h2/runner/lib/devices.mjs';
import { logText } from '../../bench/native-h2/runner/lib/marker.mjs';
import { buildStamp } from '../../bench/native-h2/runner/lib/util.mjs';
import { androidAdb } from '../../tools/lib/android-device.ts';
import { samplesDir } from '../../tools/lib/samples.ts';
import { FAILURES, problemsOf, type Reading, readingsOf, SECONDS } from './sound-rules.ts';
import { SCENE_HOST, sceneFiles } from './sound-scene.ts';

const ROOT = resolve(import.meta.dir, '../..');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.SoundActivity`;
/** The longest wait for the readings of a run, in seconds. */
const LONGEST_WAIT = 300;
/** The lines that the evidence keeps. */
const NOTES = /NULL3D_SOUND|null3D sound:|FATAL EXCEPTION|\[error\]/;

/** The seconds in which a phone may still make the ear filters, from the first sound on. */
const FILTER_SECONDS = 5;

/** What shows that a run of the ear filters played without them. */
function filterProblems(readings: readonly Reading[]): string[] {
	const plain = readings.filter((reading) => reading.second > FILTER_SECONDS && !reading.hrtf);
	return plain.length === 0 ? [] : [`${plain.length} readings ran without the ear filters`];
}

/** Requires that the rules refuse a good run once each fault is added to it. */
function checkRules(readings: readonly Reading[], log: string): string[] {
	const middle = SECONDS / 2;
	const later = (change: (reading: Reading) => Reading, only = false) =>
		readings.map((reading, i) =>
			i === middle || (i > middle && !only) ? change(reading) : reading,
		);
	const faults: [string, readonly Reading[], string?][] = [
		['one underrun', later((reading) => ({ ...reading, underruns: reading.underruns + 1 }))],
		['a missing second', readings.filter((_, i) => i !== middle)],
		['a stopped output', later((reading) => ({ ...reading, running: false }), true)],
		['a silent second', later((reading) => ({ ...reading, silentFrames: reading.frames }), true)],
		['equal-power panning', later((reading) => ({ ...reading, hrtf: false }), true)],
		['a file that did not load', readings, 'null3D sound: bird.wav did not load'],
	];
	return faults.map(([name, changed, line = '']) => {
		const { silence, rest } = problemsOf(changed, `${log}\n${line}`);
		if (silence.length + rest.length + filterProblems(changed).length === 0)
			throw new Error(`the check passes with ${name}`);
		return name;
	});
}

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
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const device = {
		platform: 'android',
		device: needed('--device'),
		osVersion: needed('--os'),
		automationName: 'UiAutomator2',
	};
	const plan = await fetchPlan(credentials, { redact });
	if (plan.parallel_sessions_running > 0) throw new Error('another cloud session runs');
	const app = await uploadApp(credentials, basename(apk), readFileSync(apk), { redact });
	const names = {
		build: `sound-${buildStamp()}`,
		session: `${device.device} sound${silent ? ' silent' : ''}`,
	};
	const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
	const session = await client.newSession(appCapabilities(device, app.appUrl, names, credentials));
	let passed = false;
	try {
		// The cloud opens only an app's launcher activity by itself.
		await client.execute(session, 'mobile: startActivity', [
			{
				component: ACTIVITY,
				stop: true,
				wait: true,
				extras: silent ? [['z', 'silent', 'true']] : [],
			},
		]);
		// Each read gives the lines since the last one.
		let log = '';
		await waitForEnd(async () => {
			log += `${logText(await client.getLog(session, 'logcat'))}\n`;
			return log;
		});
		passed = true;
		return { log: redact(log), device: { model: device.device, android: device.osVersion } };
	} finally {
		const details = await findSessionByBuild(credentials, {
			buildName: names.build,
			sessionName: names.session,
			device: device.device,
			redact,
		}).catch(() => undefined);
		if (details?.hashed_id)
			await markSession(credentials, details.hashed_id, passed, 'the sound run', { redact }).catch(
				() => {},
			);
		await client.deleteSession(session).catch(() => {});
	}
}

const [mode] = args;
if (mode === 'files') {
	writeFiles(resolve(args[1] ?? 'target/native/sound-files'));
} else if (mode === 'run' || mode === 'cloud') {
	const apk = resolve(needed('--app'));
	const { log, device } = await (mode === 'run' ? playHere(apk) : playInCloud(apk));
	const readings = readingsOf(log);
	const { silence, rest } = problemsOf(readings, log);
	const problems = silent
		? [
				...rest,
				...filterProblems(readings),
				...(silence.length === SECONDS ? [] : ['the silent control has sound']),
			]
		: [...rest, ...filterProblems(readings), ...silence];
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
					apk: { name: basename(apk), sha256: createHash('sha256').update(bytes).digest('hex') },
					control: silent ? 'every sound at level zero' : null,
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
