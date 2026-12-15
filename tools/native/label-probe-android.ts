// Installs the live app and runs the label probe on one connected device or emulator. Run from the
// repository root after building the live APK:
//   bun tools/native/label-probe-android.ts --serial emulator-5594
//
// The probe drives the production host UI bridge on a real Null3dSceneView: early label binds,
// snapshot coalescing, placement, crossing hiding, depth order, touchable labels, stale frames,
// clearing, binding capacity, strict JNI errors, the internal stop hook and start/stop. It logs
// NULL3D_LABEL_PROBE_OK or NULL3D_LABEL_PROBE_FAIL to logcat tag Null3DLabelProbe.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { androidAdb } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.LabelProbeActivity`;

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
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const timeoutMs = Number(option('--timeout') ?? 120_000);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
const apkBytes = readFileSync(apk);
const apkSha256 = createHash('sha256').update(apkBytes).digest('hex');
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

shell(`am force-stop ${PACKAGE}`, true);
console.log(adb(['install', '-r', apk]).trim());
await Bun.sleep(1500);
adb(['logcat', '-c']);
const start = shell(`am start -W -n ${ACTIVITY}`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

const deadline = Date.now() + timeoutMs;
let logs = '';
for (;;) {
	await Bun.sleep(500);
	logs = adb(['logcat', '-d', '-s', 'Null3DLabelProbe:V', 'null3d:V', 'AndroidRuntime:E']);
	const failure = ['NULL3D_LABEL_PROBE_FAIL', 'FATAL EXCEPTION'].find((marker) =>
		logs.includes(marker),
	);
	if (failure !== undefined) {
		console.error(logs);
		throw new Error(`the Android label probe failed: ${failure}`);
	}
	const ok = logs.split('\n').find((line) => line.includes('NULL3D_LABEL_PROBE_OK'));
	if (ok !== undefined) {
		const result = ok.trim();
		console.log(result);
		if (evidenceOption !== undefined) {
			const target = isAbsolute(evidenceOption) ? evidenceOption : resolve(ROOT, evidenceOption);
			mkdirSync(dirname(target), { recursive: true });
			const evidence = {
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
			};
			writeFileSync(target, `${JSON.stringify(evidence, null, '\t')}\n`);
			console.log(`evidence: ${relative(ROOT, target)}`);
		}
		process.exit(0);
	}
	if (Date.now() >= deadline) {
		console.error(logs);
		throw new Error(`the Android label probe wrote no result within ${timeoutMs / 1000} seconds`);
	}
}
