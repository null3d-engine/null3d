// Installs the live app with the small CI sketch and waits for its first frame on one connected
// device or emulator. Run from the repository root after staging the sketch and building the live
// APK:
//   bun tools/native/sketch-android.ts --serial emulator-5594
//
// The activity draws the sketch at 320 x 180, logs the measured canvas and GPU path, and logs its
// draw time in NULL3D_CI_FRAME_OK. The tool checks the measured size and tier, refuses a draw
// slower than the limit, and fails on warnings that leave a shader or worker missing.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { androidAdb, writeAndroidEvidence } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CiActivity`;
const EXPECTED_WIDTH = 320;
const EXPECTED_HEIGHT = 180;
const FAILURE_MARKERS = [
	'NULL3D_CI_FAIL',
	'NULL3D_CI_BOOT_FAIL',
	'NULL3D_CI_SKETCH_ERROR',
	'NULL3D_CI_WARN_FAIL',
	'NULL3D_CI_WORKER_RETRY',
	'asks for the permutation word',
	'needs a shader file that did not load',
	'did not load its script',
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
const lifecycleProbe = args.includes('--lifecycle-probe');
const evidenceOption = option('--evidence');
const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
if (args.includes('--serial') && !serial) throw new Error('--serial needs a device serial');
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const apkBytes = readFileSync(apk);
const apkSha256 = createHash('sha256').update(apkBytes).digest('hex');
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;
const DEFAULT_MAX_DRAW_MS = 60_000;
const timeoutMs = Number(option('--timeout') ?? 120_000);
const maxDrawMs = Number(option('--max-draw-ms') ?? DEFAULT_MAX_DRAW_MS);
const maxDrawReason = option('--max-draw-reason');
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
if (!Number.isFinite(maxDrawMs) || maxDrawMs <= 0)
	throw new Error('--max-draw-ms must be positive');
if (maxDrawMs !== DEFAULT_MAX_DRAW_MS && !maxDrawReason?.trim())
	throw new Error('--max-draw-ms other than the default needs --max-draw-reason');

const device = androidAdb(serial);
console.log(`device: ${device.adb(['get-state']).trim()}`);
const apiLevel = Number(device.shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(device.shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
const model = device.shell('getprop ro.product.model').trim();
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);
const baseEvidence = {
	commit: sourceCommit,
	dirty: sourceDirty,
	apk: relative(ROOT, apk),
	apkBytes: apkBytes.length,
	apkSha256,
	serial: device.serial ?? null,
	model,
	apiLevel,
	pageSize,
};

device.shell(`am force-stop ${PACKAGE}`, true);
console.log(device.adb(['install', '-r', apk]).trim());
await Bun.sleep(1500);
device.adb(['logcat', '-c']);
const start = device.shell(
	`am start -W -n ${ACTIVITY}${lifecycleProbe ? ' --ez lifecycle_probe true' : ''}`,
);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

if (lifecycleProbe) {
	const probeDeadline = Date.now() + timeoutMs;
	let probeLogs = '';
	for (;;) {
		await Bun.sleep(500);
		probeLogs = device.adb(['logcat', '-d', '-s', 'Null3DCi:V', 'null3d:V', 'AndroidRuntime:E']);
		if (probeLogs.includes('NULL3D_CI_LIFECYCLE_FAIL')) {
			console.error(probeLogs);
			throw new Error('the Android no-surface lifecycle probe failed');
		}
		const ok = probeLogs.split('\n').find((line) => line.includes('NULL3D_CI_LIFECYCLE_OK'));
		if (ok !== undefined) {
			const result = ok.trim();
			console.log(result);
			console.log('no-surface lifecycle probe ok');
			writeAndroidEvidence(ROOT, evidenceOption, {
				...baseEvidence,
				result,
				log: probeLogs.trimEnd(),
			});
			process.exit(0);
		}
		if (Date.now() >= probeDeadline) {
			console.error(probeLogs);
			throw new Error('the Android no-surface lifecycle probe timed out');
		}
	}
}

let logs = '';
let waitedFrom = Date.now();
let deadline = waitedFrom + timeoutMs;
let announcedRun = false;
let firstFrameLine: string | undefined;
let frameLine: string | undefined;
for (;;) {
	await Bun.sleep(500);
	logs = device.adb(['logcat', '-d', '-s', 'Null3DCi:V', 'null3d:V', 'AndroidRuntime:E']);
	const failure = FAILURE_MARKERS.find((marker) => logs.includes(marker));
	if (failure !== undefined) {
		console.error(logs);
		throw new Error(`the Android CI sketch failed: ${failure}`);
	}
	firstFrameLine = logs.split('\n').find((line) => line.includes('NULL3D_CI_FIRST_FRAME'));
	frameLine = logs.split('\n').find((line) => line.includes('NULL3D_CI_FRAME_OK'));
	if (firstFrameLine !== undefined && frameLine !== undefined) break;
	if (!announcedRun && logs.includes('NULL3D_CI_RUN_START')) {
		announcedRun = true;
		waitedFrom = Date.now();
		deadline = waitedFrom + timeoutMs;
	}
	if (Date.now() >= deadline) {
		console.error(logs);
		throw new Error(`the Android CI sketch drew no frame within ${timeoutMs / 1000} seconds`);
	}
}
const measured = /NULL3D_CI_FIRST_FRAME\b.*\bcanvas=(\d+)x(\d+)\b.*\btier=([A-Za-z0-9_-]+)/.exec(
	firstFrameLine,
);
if (measured === null)
	throw new Error(`the first frame line gives no canvas and tier: ${firstFrameLine.trim()}`);
const width = Number(measured[1]);
const height = Number(measured[2]);
const tier = measured[3];
if (width !== EXPECTED_WIDTH || height !== EXPECTED_HEIGHT) {
	throw new Error(
		`the sketch drew a ${width}x${height} canvas, expected ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`,
	);
}
if (tier !== 'webgpu' && tier !== 'webgpu-compat') {
	throw new Error(`the sketch drew on ${tier}, expected WebGPU`);
}
const ms = Number(/NULL3D_CI_FRAME_OK\b.*\bms=(\d+)/.exec(frameLine)?.[1] ?? NaN);
if (!Number.isFinite(ms)) throw new Error(`the frame line names no draw time: ${frameLine.trim()}`);
console.log(firstFrameLine.trim());
console.log(frameLine.trim());
if (ms > maxDrawMs) {
	throw new Error(`the Android CI sketch took ${ms} ms to draw, over the ${maxDrawMs} ms limit`);
}
console.log(`first frame drew in ${ms} ms on ${width}x${height} ${tier}`);
writeAndroidEvidence(ROOT, evidenceOption, {
	...baseEvidence,
	result: frameLine.trim(),
	log: logs.trimEnd(),
	maxDrawMs,
	...(maxDrawReason === undefined ? {} : { maxDrawReason }),
});
