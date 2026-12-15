// Installs the live app and runs the Creek interaction probe on one connected device or emulator.
// Run from the repository root after staging the sketch and building the live APK:
//   bun tools/native/creek-interaction-android.ts --serial emulator-5584
//
// The probe drives the native controls, scene touch, wheel, keys, gamepad, rotation, pause and
// resume, and focus loss, and logs NULL3D_CREEK_INTERACTION_OK or NULL3D_CREEK_INTERACTION_FAIL to
// logcat tag Null3DCreekProbe. The runner sends Home when the probe is ready, then brings the task
// back to the front.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { androidAdb, writeAndroidEvidence } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CreekActivity`;
const FAILURE_MARKERS = [
	'NULL3D_CREEK_INTERACTION_FAIL',
	'NULL3D_CREEK_FAIL',
	'NULL3D_CREEK_BOOT_FAIL',
	'FATAL EXCEPTION',
];

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const evidenceOption = option('--evidence');
const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
if (args.includes('--serial') && !serial) throw new Error('--serial needs a device serial');
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const timeoutMs = Number(option('--timeout') ?? 240_000);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
const apkBytes = readFileSync(apk);
const apkSha256 = createHash('sha256').update(apkBytes).digest('hex');
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;

const device = androidAdb(serial);
console.log(`device: ${device.adb(['get-state']).trim()}`);
const apiLevel = Number(device.shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(device.shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
const model = device.shell('getprop ro.product.model').trim();
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);

device.shell(`am force-stop ${PACKAGE}`, true);
console.log(device.adb(['install', '-r', apk]).trim());
await Bun.sleep(1500);
device.adb(['logcat', '-c']);
const start = device.shell(`am start -W -n ${ACTIVITY} --ez interaction_probe true`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

const deadline = Date.now() + timeoutMs;
let logs = '';
let homeSent = false;
let homePaused = false;
let homeResumed = false;
for (;;) {
	await Bun.sleep(300);
	logs = device.adb([
		'logcat',
		'-d',
		'-s',
		'Null3DCreek:V',
		'Null3DCreekProbe:V',
		'Null3DCreekControls:V',
		'null3d:V',
		'AndroidRuntime:E',
	]);
	const failure = FAILURE_MARKERS.find((marker) => logs.includes(marker));
	if (failure !== undefined) {
		console.error(logs);
		throw new Error(`the Android Creek interaction probe failed: ${failure}`);
	}
	if (!homeSent && logs.includes('NULL3D_CREEK_PROBE_STAGE home-ready')) {
		console.log('sending Home for the pause and resume check');
		device.shell('input keyevent KEYCODE_HOME');
		homeSent = true;
	}
	if (homeSent && !homePaused && logs.includes('NULL3D_CREEK_PROBE_LIFECYCLE paused')) {
		await Bun.sleep(500);
		console.log('returning the task to the front');
		device.shell(`am start -W -n ${ACTIVITY} -f 0x00020000`);
		homePaused = true;
	}
	if (homePaused && !homeResumed && logs.includes('NULL3D_CREEK_PROBE_LIFECYCLE resumed')) {
		homeResumed = true;
	}
	const ok = logs.split('\n').find((line) => line.includes('NULL3D_CREEK_INTERACTION_OK'));
	if (ok !== undefined) {
		const result = ok.trim();
		console.log(result);
		if (evidenceOption !== undefined) {
			writeAndroidEvidence(ROOT, evidenceOption, {
				commit: sourceCommit,
				dirty: sourceDirty,
				apk: relative(ROOT, apk),
				apkBytes: apkBytes.length,
				apkSha256,
				serial: device.serial ?? null,
				model,
				apiLevel,
				pageSize,
				result,
				log: logs.trimEnd(),
			});
		}
		process.exit(0);
	}
	if (Date.now() >= deadline) {
		console.error(logs);
		throw new Error(
			`the Android Creek interaction probe wrote no result within ${timeoutMs / 1000} seconds`,
		);
	}
}
