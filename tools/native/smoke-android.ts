// Installs and runs the Android smoke app on one connected device or emulator. Run from the
// repository root after tools/native/build-android-lib.ts:
//   bun tools/native/smoke-android.ts --serial emulator-5594
//
// The app starts an engine through the Android platform layer, reads assets, configures the
// surface, pauses and resumes, and runs the platform self check. It logs
// NULL3D_ANDROID_SMOKE_OK or NULL3D_ANDROID_SMOKE_FAIL to logcat tag Null3DSmoke.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { androidAdb, readAndroidApp } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const APK = join(ROOT, 'platforms/android/app/build/outputs/apk/debug/app-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.smoke';
const ACTIVITY = `${PACKAGE}/.MainActivity`;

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
const evidenceOption = option('--evidence');
if (!existsSync(APK)) throw new Error(`missing ${APK}; run bun tools/native/build-android-lib.ts`);
const app = readAndroidApp(APK);
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;

const device = androidAdb(serial);
const { adb, shell } = device;

console.log(`device: ${adb(['get-state']).trim()}`);
const apiLevel = Number(shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
const model = shell('getprop ro.product.model').trim();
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

/**
 * The app configures the surface at wrong moments on purpose. A window that is away is normal on
 * Android, so its line has no error level, which a check of a run refuses. A size of zero is a fault.
 */
const SURFACE_LINES = [
	{ text: 'the Android surface cannot be configured while paused', fault: false },
	{ text: 'no Android native window is attached', fault: false },
	{ text: 'surface width and height must be positive', fault: true },
];
function checkSurfaceLines(log: string): void {
	for (const { text, fault } of SURFACE_LINES) {
		const lines = log.split('\n').filter((line) => line.includes(`configureSurface: ${text}`));
		if (lines.length === 0 || lines.some((line) => line.includes('[error]') !== fault))
			throw new Error(`the log needs "${text}" ${fault ? 'with' : 'without'} the error level`);
	}
}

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
		const result = ok.trim();
		console.log(result);
		checkSurfaceLines(logs);
		if (evidenceOption !== undefined) {
			const target = isAbsolute(evidenceOption) ? evidenceOption : resolve(ROOT, evidenceOption);
			mkdirSync(dirname(target), { recursive: true });
			const evidence = {
				commit: sourceCommit,
				dirty: sourceDirty,
				apk: relative(ROOT, APK),
				...app,
				serial: device.serial ?? null,
				model,
				apiLevel,
				pageSize,
				result,
				log: logs.trimEnd(),
			};
			writeFileSync(target, `${JSON.stringify(evidence, null, '\t')}\n`);
			console.log(`evidence: ${relative(ROOT, target)}`);
		}
		process.exit(0);
	}
}
console.error(logs);
throw new Error('the Android smoke test wrote no result within 60 seconds');
