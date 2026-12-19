// Changes the window of the live Creek app again and again, while the scene loads and afterwards,
// on one connected device or emulator. Run from the repository root after staging the Creek sketch
// and building the live APK:
//   bun tools/native/window-stress-android.ts --serial emulator-5594
//   bun tools/native/window-stress-android.ts --serial <phone> --launches 1 --rounds 1
//
// One round covers the app with a system dialog twice, goes home and returns, turns the screen,
// changes its size, opens the notification shade, and locks and unlocks the phone. Each launch runs
// up to the named number of rounds while the scene loads, and then the same number afterwards.
//
// The rule: each launch keeps its process, the log names no failed window, scene or app, and the
// picture on the screen moves after the changes during the load and after each later round.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { androidAdb, findAdb } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CreekActivity`;
const READY = 'NULL3D_CREEK_SCENE_OK';
/** Log lines that fail a run. The first ones show a second graphics surface on one window. */
const FAILURES = [
	/BufferQueueProducer.*already connected/,
	/NATIVE_WINDOW_IN_USE/,
	/a graphics call still used the window/,
	/draws off screen until the window is ready: (cannot query|the window's previous surface)/,
	/the window surface was not destroyed/,
	/NULL3D_CREEK_(BOOT_|ATTACH_|CONFIGURE_|SURFACE_)?FAIL/,
	/FATAL EXCEPTION/,
	/ANR in dev\.null3d/,
	/the native host is closed/,
];
/** The waits after a change, in milliseconds, which meet the app at different points of its work. */
const PAUSES = [150, 700, 40, 1500, 300, 2500];

const args = process.argv.slice(2);
function option(name: string, fallback: string): string {
	const at = args.indexOf(name);
	if (at === -1) return fallback;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
}
function count(name: string, fallback: number): number {
	const value = Number(option(name, String(fallback)));
	if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
	return value;
}
const serial = option('--serial', process.env.ANDROID_SERIAL ?? '');
if (!serial) throw new Error('--serial needs a device serial');
const apk = option(
	'--apk',
	join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk'),
);
if (!existsSync(apk)) throw new Error(`missing ${apk}; build the live app first`);
const launches = count('--launches', 3);
const rounds = count('--rounds', 5);
const loadLimitMs = count('--load-limit', 600) * 1000;
const logPath = option('--log', join(ROOT, 'target/window-stress/device.log'));
mkdirSync(dirname(logPath), { recursive: true });

const device = androidAdb(serial);
const shell = (command: string) => device.shell(command, true);
const key = (name: string) => shell(`input keyevent ${name}`);
/** The launcher's own start, which makes the app once and brings it back to the front later. */
const START = `am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${ACTIVITY}`;

let waits = 0;
const settle = () => Bun.sleep(PAUSES[waits++ % PAUSES.length] ?? 0);

async function systemDialog(): Promise<void> {
	shell('am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT hi');
	await Bun.sleep(900);
	await settle();
	key('BACK');
}

async function homeAndBack(): Promise<void> {
	key('HOME');
	await settle();
	shell(START);
}

async function turn(): Promise<void> {
	for (const rotation of [1, 0, 3, 0]) {
		shell(`settings put system user_rotation ${rotation}`);
		await settle();
	}
}

async function resize(): Promise<void> {
	shell('wm size 900x1600');
	await settle();
	shell('wm size reset');
}

async function shade(): Promise<void> {
	shell('cmd statusbar expand-notifications');
	await settle();
	shell('cmd statusbar collapse');
}

async function lock(): Promise<void> {
	key('SLEEP');
	await settle();
	key('WAKEUP');
	shell('wm dismiss-keyguard');
}

const CHANGES = { systemDialog, homeAndBack, turn, again: systemDialog, resize, shade, lock };
const done: Record<string, number> = {};

/** Runs one round of changes, until `stop` says that the phase ended. */
async function round(stop: () => boolean = () => false): Promise<void> {
	for (const [name, change] of Object.entries(CHANGES)) {
		if (stop()) return;
		await change();
		await settle();
		const total = name === 'again' ? 'systemDialog' : name;
		done[total] = (done[total] ?? 0) + 1;
	}
}

/** The middle of the screen as raw pixels, without the bars at the top and the bottom. */
function screen(): Uint8Array {
	const result = Bun.spawnSync([findAdb(), '-s', serial, 'exec-out', 'screencap']);
	const bytes = new Uint8Array(result.stdout);
	return bytes.subarray(Math.floor(bytes.length * 0.15), Math.floor(bytes.length * 0.85));
}

/** Whether the app shows a picture that moves within the time limit. */
async function pictureMoves(limitMs: number): Promise<boolean> {
	const deadline = Date.now() + limitMs;
	let before = screen();
	while (Date.now() < deadline) {
		await Bun.sleep(1500);
		const after = screen();
		let changed = 0;
		const levels = new Set<number>();
		// An odd step visits every colour channel.
		for (let at = 0; at < after.length; at += 97) {
			levels.add(after[at] ?? 0);
			if (Math.abs((after[at] ?? 0) - (before[at] ?? 0)) > 2) changed++;
		}
		const inFront = shell('dumpsys window')
			.match(/mCurrentFocus=.*/)?.[0]
			?.includes(PACKAGE);
		if (before.length === after.length && changed > 200 && levels.size > 32 && inFront) return true;
		before = after;
	}
	return false;
}

const readLog = () => readFileSync(logPath, 'utf8');

async function launch(index: number): Promise<string[]> {
	shell(`am force-stop ${PACKAGE}`);
	device.adb(['logcat', '-c']);
	const file = openSync(logPath, 'w');
	const logcat = Bun.spawn([findAdb(), '-s', serial, 'logcat', '-v', 'threadtime'], {
		stdout: file,
		stderr: 'ignore',
	});
	const problems: string[] = [];
	try {
		const start = device.shell(START);
		if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);
		const pid = shell(`pidof ${PACKAGE}`).trim();
		const ended = () => {
			const log = readLog();
			return log.includes(READY) || FAILURES.some((failure) => failure.test(log));
		};
		const before = { ...done };
		const deadline = Date.now() + loadLimitMs;
		for (let at = 0; at < rounds && !ended(); at++) await round(ended);
		const loading = Object.entries(done).map(([name, n]) => `${name} ${n - (before[name] ?? 0)}`);
		console.log(`launch ${index}: changes while the scene loaded: ${loading.join(', ')}`);
		while (!ended() && Date.now() < deadline) await Bun.sleep(500);
		if (!readLog().includes(READY)) problems.push('the scene did not become ready');
		else if (!(await pictureMoves(30_000))) problems.push('the picture stood still after the load');
		for (let at = 1; at <= rounds && problems.length === 0; at++) {
			await round();
			if (!(await pictureMoves(30_000))) problems.push(`the picture stood still after round ${at}`);
		}
		const last = shell(`pidof ${PACKAGE}`).trim();
		if (last !== pid) problems.push(`the process changed from ${pid} to ${last || 'none'}`);
	} finally {
		logcat.kill();
		await logcat.exited;
		closeSync(file);
	}
	for (const line of readLog().split('\n')) {
		if (FAILURES.some((failure) => failure.test(line))) problems.push(line.trim());
	}
	return problems;
}

const android = shell('getprop ro.build.version.sdk').trim();
console.log(`device: ${shell('getprop ro.product.model').trim()}, Android API ${android}`);
const rotation = shell('settings get system accelerometer_rotation').trim();
shell('settings put system accelerometer_rotation 0');
let failed = 0;
let offScreen = 0;
try {
	if (!args.includes('--no-install')) device.adb(['install', '-r', apk]);
	for (let index = 1; index <= launches; index++) {
		const problems = await launch(index);
		for (const [, frames] of readLog().matchAll(/the window is ready after (\d+) frames/g)) {
			offScreen += Number(frames);
		}
		console.log(`launch ${index}: ${problems.length === 0 ? 'pass' : 'fail'}`);
		for (const problem of problems.slice(0, 20)) console.log(`  ${problem}`);
		if (problems.length > 0) failed++;
	}
} finally {
	shell('wm size reset');
	shell('settings put system user_rotation 0');
	shell(`settings put system accelerometer_rotation ${/^[01]$/.test(rotation) ? rotation : 1}`);
}
const totals = Object.entries(done).map(([name, n]) => `${name} ${n}`);
console.log(`changes: ${totals.join(', ')}`);
console.log(`frames drawn off screen while the window changed: ${offScreen}`);
console.log(`${launches - failed} of ${launches} launches passed`);
process.exit(failed === 0 ? 0 : 1);
