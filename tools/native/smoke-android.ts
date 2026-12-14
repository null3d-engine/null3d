// Installs and runs the Android smoke app on one connected device or emulator. Run from the
// repository root after tools/native/build-android-lib.ts:
//   bun tools/native/smoke-android.ts --serial emulator-5594
//
// The app starts an engine through the Android platform layer, reads assets, configures the
// surface, pauses and resumes, and runs the platform self check. It logs
// NULL3D_ANDROID_SMOKE_OK or NULL3D_ANDROID_SMOKE_FAIL to logcat tag Null3DSmoke.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const APK = join(ROOT, 'platforms/android/app/build/outputs/apk/debug/app-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.smoke';
const ACTIVITY = `${PACKAGE}/.MainActivity`;

const args = process.argv.slice(2);
const serialFlag = args.indexOf('--serial');
const serial = serialFlag !== -1 ? args[serialFlag + 1] : process.env.ANDROID_SERIAL || undefined;
if (serialFlag !== -1 && !serial) throw new Error('--serial needs a device serial');
if (!existsSync(APK)) throw new Error(`missing ${APK}; run bun tools/native/build-android-lib.ts`);

/** The Android SDK's adb, or adb from PATH. */
function findAdb(): string {
	if (process.env.ADB) return process.env.ADB;
	const sdk =
		process.env.ANDROID_HOME ??
		join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
	const candidate = join(sdk, 'platform-tools/adb');
	return existsSync(candidate) ? candidate : 'adb';
}

const ADB = findAdb();

function adb(argv: string[], allowFailure = false): string {
	const result = Bun.spawnSync([ADB, ...(serial ? ['-s', serial] : []), ...argv]);
	const output = result.stdout.toString() + result.stderr.toString();
	if (result.exitCode !== 0 && !allowFailure) {
		throw new Error(`adb ${argv.join(' ')} failed:\n${output}`);
	}
	return output;
}

function shell(command: string, allowFailure = false): string {
	return adb(['shell', command], allowFailure);
}

console.log(`device: ${adb(['get-state']).trim()}`);
const apiLevel = Number(shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);
if (pageSize !== 16384 && !args.includes('--allow-other-page-sizes')) {
	throw new Error(
		`the device page size is ${pageSize}, not 16384; use a 16 KB emulator or pass --allow-other-page-sizes`,
	);
}

shell(`am force-stop ${PACKAGE}`, true);
const install = adb(['install', '-r', APK]);
console.log(install.trim());
// Package updates can relaunch an activity that starts in the same moment; wait for the
// installation broadcasts to settle before starting the app.
await Bun.sleep(1500);
adb(['logcat', '-c']);
const start = shell(`am start -W -n ${ACTIVITY}`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

let logs = '';
for (let waited = 0; waited <= 60000; waited += 500) {
	await Bun.sleep(500);
	logs = adb(['logcat', '-d', '-s', 'Null3DSmoke:V', 'null3d:V', 'AndroidRuntime:E']);
	if (logs.includes('NULL3D_ANDROID_SMOKE_FAIL')) {
		console.error(logs);
		throw new Error('the Android smoke test failed');
	}
	const ok = logs.split('\n').find((line) => line.includes('NULL3D_ANDROID_SMOKE_OK'));
	if (ok) {
		console.log(ok.trim());
		process.exit(0);
	}
}
console.error(logs);
throw new Error('the Android smoke test wrote no result within 60 seconds');
