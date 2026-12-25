// Changes the window of the live Creek app again and again, while the scene loads and afterwards,
// on one connected device or emulator. Run from the repository root after staging the Creek sketch
// and building the live APK:
//   bun tools/native/window-stress-android.ts --serial emulator-5594
//   bun tools/native/window-stress-android.ts --serial <phone> --launches 1 --rounds 1
//   bun tools/native/window-stress-android.ts --serial emulator-5594 --openings 10
//
// One round covers the app with a system dialog twice, goes home and returns, turns the screen,
// changes its size, starts the app from outside the launcher, opens the notification shade, and
// locks and unlocks the phone. Each launch runs up to the named number of rounds while the scene
// loads, and then the same number afterwards.
//
// The rule: each launch keeps its process and its one screen, the log names no failed window, scene or app, and the
// picture on the screen moves after the changes during the load and after each later round.
//
// With --openings, one launch leaves the scene with the back key and opens it again that number of
// times instead. Some openings wait until the old scene has closed and some do not, and after every
// third one an extra opening ends during its load. The process must stay the same, and each opening
// must show a picture that moves. The memory of the later openings may exceed that of the early ones
// by a tenth at most, and their threads and open files by a few. The log of each opening also gives
// the time from leaving the scene to its end, and from a new start to its first picture.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { failureIn } from '../../bench/native-h2/runner/lib/app-log.mjs';
import { androidAdb, findAdb } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CreekActivity`;
const READY = 'NULL3D_CREEK_SCENE_OK';
const CLOSED = 'NULL3D_CREEK_CLOSED';
/** The marks whose times show how long a player waits, and the part that the GPU has in a close. */
const MARKS =
	/(\d+):(\d+):([\d.]+) .*(?:NULL3D_CREEK_(START|REPLAY|FRAME_OK|LEAVE|CLOSED)\b|close: (\d+) ms for the GPU to give)/g;
/**
 * The longest close of a scene whose script is free to hear that the player leaves. An emulator may also
 * wait for its GPU, which the load of the computer slows.
 */
const CLOSE_LIMIT_S = 2;
/**
 * How many more threads or files the later openings may hold. The two groups that are compared lie
 * six openings apart, so one thread or file that each opening leaves behind exceeds this.
 */
const LEFT_OPEN_LIMIT = 5;
/**
 * Log lines that fail a run, besides the failures of every Creek run. The first ones show a second
 * graphics surface on one window.
 */
const FAILURES = [
	'connect: already connected',
	'NATIVE_WINDOW_IN_USE',
	'draws off screen until the window is ready: cannot query',
	"draws off screen until the window is ready: the window's previous surface",
	'the window surface was not destroyed',
	'NULL3D_CREEK_ATTACH_FAIL',
	'NULL3D_CREEK_CONFIGURE_FAIL',
	'NULL3D_CREEK_SURFACE_FAIL',
	'ANR in dev.null3d',
	'the native host is closed',
	'the host has not closed yet',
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
const openings = args.includes('--openings') ? count('--openings', 10) : 0;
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

/** The window that takes the keys, or an empty text while the system changes it. */
const focus = () => shell('dumpsys window').match(/mCurrentFocus=Window\{(.*)\}/)?.[1] ?? '';
/** The number of the app's process, or an empty text. */
const processId = () => shell(`pidof ${PACKAGE}`).trim();
const dialogInFront = () => /Resolver|Chooser/.test(focus());

async function until(done: () => boolean, what: string): Promise<void> {
	const deadline = Date.now() + 90_000;
	while (!done()) {
		if (Date.now() > deadline) throw new Error(`${what}; the window in front is ${focus()}`);
		await Bun.sleep(100);
	}
}

async function systemDialog(): Promise<void> {
	shell('am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT hi');
	// The back key without a dialog would close the app.
	await until(dialogInFront, 'the system dialog did not open');
	await settle();
	key('BACK');
	await until(() => !dialogInFront(), 'the system dialog did not close');
}

async function homeAndBack(): Promise<void> {
	key('HOME');
	await settle();
	shell(START);
}

/** Opens the game as a notification or another app does, with a start unlike the launcher's. */
async function otherStart(): Promise<void> {
	shell(`am start -n ${ACTIVITY}`);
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

const CHANGES = {
	systemDialog,
	homeAndBack,
	turn,
	again: systemDialog,
	resize,
	otherStart,
	shade,
	lock,
};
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

/** Returns null when the app shows a picture that moves within the time limit, or what it saw. */
async function stillPicture(limitMs: number): Promise<string | null> {
	const deadline = Date.now() + limitMs;
	let seen = '';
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
		const front = focus();
		const moves = before.length === after.length && changed > 200 && levels.size > 32;
		if (moves && front.includes(PACKAGE)) return null;
		seen = `${changed} samples changed, ${levels.size} levels, in front: ${front}`;
		before = after;
	}
	return seen;
}

/** The log lines that fail a run: the first failure of the app, and each line of the window's own list. */
const failuresIn = (log: string): string[] => [
	...[failureIn(log) ?? []].flat(),
	...log.split('\n').filter((line) => FAILURES.some((failure) => line.includes(failure))),
];

const logOf = (index: number) => logPath.replace(/(\.\w+)?$/, `-${index}$1`);

const logHas = (log: string, text: string) => log.split(text).length - 1;

/** What one process holds: its own memory and swap in megabytes, its threads and its open files. */
interface Holdings {
	memory: number;
	threads: number;
	files: number;
}

/**
 * Files that say nothing about a leak: the fences of the last frames, which Android keeps with a
 * window up to a fixed number, and the pipes of the emulator's graphics driver.
 */
const KEPT_BY_SYSTEM = /sync_file|goldfish_pipe/;

function holdings(pid: string): Holdings {
	const status = shell(`run-as ${PACKAGE} cat /proc/${pid}/status`);
	const field = (name: string) => Number(status.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1]);
	return {
		memory: Math.round((field('RssAnon') + field('VmSwap')) / 1024),
		threads: field('Threads'),
		files: shell(`run-as ${PACKAGE} ls -l /proc/${pid}/fd`)
			.split('\n')
			.filter((line) => line.includes('->') && !KEPT_BY_SYSTEM.test(line)).length,
	};
}

/** Names each holding that the last three openings have too much of, against openings two to four. */
function growth(seen: Holdings[]): string[] {
	if (seen.length < 7) return [];
	const problems: string[] = [];
	for (const name of ['memory', 'threads', 'files'] as const) {
		const mean = (part: Holdings[]) => part.reduce((sum, one) => sum + one[name], 0) / part.length;
		const early = mean(seen.slice(1, 4));
		const late = mean(seen.slice(-3));
		const limit = name === 'memory' ? early * 1.1 : early + LEFT_OPEN_LIMIT;
		if (!(late <= limit)) {
			problems.push(`${name} grew from ${early.toFixed(0)} to ${late.toFixed(0)}`);
		}
	}
	return problems;
}

/**
 * Prints how long each scene took to close, and each start to get a host and a first picture. Names
 * each close that was too slow.
 */
function checkTimes(log: string): string[] {
	const problems: string[] = [];
	const emulator = serial.startsWith('emulator-');
	const seconds = (from: number, to: number) => `${(to - from).toFixed(1)} s`;
	let start = Number.NaN;
	let leave = Number.NaN;
	let gpu = 0;
	for (const [, hours, minutes, rest, mark, gpuMs] of log.matchAll(MARKS)) {
		const at = Number(hours) * 3600 + Number(minutes) * 60 + Number(rest);
		if (gpuMs !== undefined) gpu = Number(gpuMs) / 1000;
		else if (mark === 'START') start = at;
		else if (mark === 'LEAVE') leave = at;
		else if (mark === 'REPLAY') console.log(`  new start to its own host: ${seconds(start, at)}`);
		else if (mark === 'FRAME_OK')
			console.log(`  new start to first picture: ${seconds(start, at)}`);
		else {
			const text = `left to closed: ${seconds(leave, at)}, of which the GPU ${gpu.toFixed(1)} s`;
			console.log(`  ${text}`);
			if (!(at - leave - (emulator ? gpu : 0) <= CLOSE_LIMIT_S))
				problems.push(`a slow close: ${text}`);
		}
	}
	return problems;
}

/** Opens the scene, leaves it with the back key, and opens it again in the same process. */
async function reopen(readLog: () => string, pid: string): Promise<string[]> {
	const seen: Holdings[] = [];
	let ready = 0;
	let left = 0;
	const failed = () => failuresIn(readLog()).length > 0;
	const waitFor = async (text: string, times: number, limitMs: number): Promise<boolean> => {
		const deadline = Date.now() + limitMs;
		while (logHas(readLog(), text) < times) {
			if (failed() || Date.now() > deadline) return false;
			if (processId() !== pid) return false;
			await Bun.sleep(500);
		}
		return true;
	};
	const leave = () => {
		key('BACK');
		left++;
	};
	for (let opening = 1; opening <= openings; opening++) {
		const started = Date.now();
		if (opening > 1) shell(START);
		if (!(await waitFor(READY, ++ready, loadLimitMs)))
			return [`opening ${opening} showed no scene`];
		const loadS = Math.round((Date.now() - started) / 1000);
		const still = await stillPicture(30_000);
		if (still !== null) return [`the picture stood still in opening ${opening}: ${still}`];
		const now = holdings(pid);
		seen.push(now);
		const { memory, threads, files } = now;
		console.log(
			`opening ${opening}: ready after ${loadS} s, the picture moves, ` +
				`${memory} MB, ${threads} threads, ${files} files`,
		);
		leave();
		if (opening % 2 === 1) {
			if (!(await waitFor(CLOSED, left, 60_000))) return [`opening ${opening} did not close`];
			await Bun.sleep(2000);
			const closed = holdings(pid);
			console.log(
				`  closed: ${closed.memory} MB, ${closed.threads} threads, ${closed.files} files`,
			);
		}
		if (opening % 3 === 0) {
			shell(START);
			await Bun.sleep(opening * 5000);
			const early = logHas(readLog(), READY) === ready;
			if (!early) ready++;
			leave();
			console.log(`  an extra opening ended ${early ? 'during' : 'after'} its load`);
		}
	}
	if (!(await waitFor(CLOSED, left, 60_000))) return ['the last opening did not close'];
	return growth(seen);
}

async function launch(index: number): Promise<string[]> {
	const readLog = () => readFileSync(logOf(index), 'utf8');
	shell(`am force-stop ${PACKAGE}`);
	device.adb(['logcat', '-c']);
	const file = openSync(logOf(index), 'w');
	const logcat = Bun.spawn([findAdb(), '-s', serial, 'logcat', '-v', 'threadtime'], {
		stdout: file,
		stderr: 'ignore',
	});
	const problems: string[] = [];
	try {
		const start = device.shell(START);
		if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);
		// The start command can return before Android has made the process.
		let pid = '';
		await until(() => {
			pid = processId();
			return pid !== '';
		}, 'Android started no process');
		if (openings > 0) {
			problems.push(...(await reopen(readLog, pid)));
			problems.push(...checkTimes(readLog()));
			const last = processId();
			if (last !== pid) problems.push(`the process changed from ${pid} to ${last || 'none'}`);
			return problems.concat(failuresIn(readLog()));
		}
		const ended = () => {
			const log = readLog();
			return log.includes(READY) || failuresIn(log).length > 0;
		};
		const before = { ...done };
		const deadline = Date.now() + loadLimitMs;
		for (let at = 0; at < rounds && !ended(); at++) await round(ended);
		const loading = Object.entries(done).map(([name, n]) => `${name} ${n - (before[name] ?? 0)}`);
		console.log(`launch ${index}: changes while the scene loaded: ${loading.join(', ')}`);
		while (!ended() && Date.now() < deadline) await Bun.sleep(500);
		if (!readLog().includes(READY)) problems.push('the scene did not become ready');
		for (let at = 0; at <= rounds && problems.length === 0; at++) {
			if (at > 0) await round();
			const seen = await stillPicture(30_000);
			if (seen !== null) problems.push(`the picture stood still after round ${at}: ${seen}`);
		}
		const last = processId();
		const starts = readLog().split('NULL3D_CREEK_START').length - 1;
		if (starts !== 1) problems.push(`the app opened ${starts} times in one launch`);
		if (last !== pid) problems.push(`the process changed from ${pid} to ${last || 'none'}`);
	} finally {
		logcat.kill();
		await logcat.exited;
		closeSync(file);
	}
	return problems.concat(failuresIn(readLog()));
}

const android = shell('getprop ro.build.version.sdk').trim();
console.log(`device: ${shell('getprop ro.product.model').trim()}, Android API ${android}`);
const rotation = shell('settings get system accelerometer_rotation').trim();
shell('settings put system accelerometer_rotation 0');
// A busy emulator freezes the system's own apps, and their messages would cover the app. The log
// still names an app that does not respond.
const hidden = shell('settings get global hide_error_dialogs').trim();
shell('settings put global hide_error_dialogs 1');
let failed = 0;
let offScreen = 0;
try {
	if (!args.includes('--no-install')) device.adb(['install', '-r', apk]);
	for (let index = 1; index <= launches; index++) {
		const problems = await launch(index);
		const log = readFileSync(logOf(index), 'utf8');
		for (const [, frames] of log.matchAll(/the window is ready after (\d+) frames/g)) {
			offScreen += Number(frames);
		}
		console.log(`launch ${index}: ${problems.length === 0 ? 'pass' : 'fail'}`);
		for (const problem of problems.slice(0, 20)) console.log(`  ${problem}`);
		if (problems.length > 0) failed++;
	}
} finally {
	shell('wm size reset');
	shell('settings put system user_rotation 0');
	shell(`settings put global hide_error_dialogs ${/^[01]$/.test(hidden) ? hidden : 0}`);
	shell(`settings put system accelerometer_rotation ${/^[01]$/.test(rotation) ? rotation : 1}`);
}
const totals = Object.entries(done).map(([name, n]) => `${name} ${n}`);
console.log(`changes: ${totals.join(', ')}`);
console.log(`frames drawn off screen while the window changed: ${offScreen}`);
console.log(`${launches - failed} of ${launches} launches passed`);
process.exit(failed === 0 ? 0 : 1);
