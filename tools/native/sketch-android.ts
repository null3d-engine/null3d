// Installs the live app with the small CI sketch and waits for its first frame on one connected
// device or emulator. Run from the repository root after staging the sketch and building the live
// APK:
//   bun tools/native/sketch-android.ts --serial emulator-5594
//
// The activity draws the sketch at 320 x 180, logs NULL3D_CI_FRAME_OK with its draw time, and logs
// NULL3D_CI_FAIL if the sketch or engine fails. The tool refuses a draw slower than the limit.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { androidAdb } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CiActivity`;

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
if (args.includes('--serial') && !serial) throw new Error('--serial needs a device serial');
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const timeoutMs = Number(option('--timeout') ?? 120_000);
const maxDrawMs = Number(option('--max-draw-ms') ?? 60_000);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
if (!Number.isFinite(maxDrawMs) || maxDrawMs <= 0)
	throw new Error('--max-draw-ms must be positive');

const device = androidAdb(serial);
console.log(`device: ${device.adb(['get-state']).trim()}`);
const apiLevel = Number(device.shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(device.shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);

device.shell(`am force-stop ${PACKAGE}`, true);
console.log(device.adb(['install', '-r', apk]).trim());
await Bun.sleep(1500);
device.adb(['logcat', '-c']);
const start = device.shell(`am start -W -n ${ACTIVITY}`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

let logs = '';
let frameLine: string | undefined;
for (let waited = 0; waited <= timeoutMs; waited += 500) {
	await Bun.sleep(500);
	logs = device.adb(['logcat', '-d', '-s', 'Null3DCi:V', 'null3d:V', 'AndroidRuntime:E']);
	if (
		logs.includes('NULL3D_CI_FAIL') ||
		logs.includes('NULL3D_CI_BOOT_FAIL') ||
		logs.includes('NULL3D_CI_SKETCH_ERROR') ||
		logs.includes('FATAL EXCEPTION')
	) {
		console.error(logs);
		throw new Error('the Android CI sketch failed');
	}
	frameLine = logs.split('\n').find((line) => line.includes('NULL3D_CI_FRAME_OK'));
	if (frameLine !== undefined) break;
}
if (frameLine === undefined) {
	console.error(logs);
	throw new Error(`the Android CI sketch drew no frame within ${timeoutMs / 1000} seconds`);
}
const ms = Number(/NULL3D_CI_FRAME_OK\b.*\bms=(\d+)/.exec(frameLine)?.[1] ?? NaN);
if (!Number.isFinite(ms)) throw new Error(`the frame line names no draw time: ${frameLine.trim()}`);
console.log(frameLine.trim());
if (ms > maxDrawMs) {
	throw new Error(`the Android CI sketch took ${ms} ms to draw, over the ${maxDrawMs} ms limit`);
}
console.log(`first frame drew in ${ms} ms`);
