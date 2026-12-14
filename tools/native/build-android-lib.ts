// Builds the Android library (AAR) and the smoke app (APK), with the Rust core, the chosen
// JavaScriptCore library and the shared C++ host. Run from the repository root:
//   bun tools/native/build-android-lib.ts
//
// libjsc.so comes from bench/native-h2/jsc-choice/scripts/build-webkit.sh and is not in git. The
// script checks its pinned SHA-256 and that every library in the AAR has 16 KB page alignment.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildNative, checkAlignment, ndkTools, run } from '../build-native';

const ROOT = join(import.meta.dir, '../..');
const ANDROID = join(ROOT, 'platforms/android');
const JSC_DIR = join(ROOT, 'bench/native-h2/jsc-choice/engines/webkit2545');
const JSC_LIB = join(JSC_DIR, 'jniLibs/arm64-v8a/libjsc.so');
const JSC_SHA256 = 'f62746b72b84d5dfae36ff6c3e0db945cb863e5c87dbee0c3866d1bfb1410862';
const AAR = join(ANDROID, 'lib/build/outputs/aar/lib-debug.aar');
const APK = join(ANDROID, 'app/build/outputs/apk/debug/app-debug.apk');
const UNPACKED = join(ROOT, 'target/android-host/aar');
const LIBRARIES = ['libnative_host.so', 'libjsc.so', 'libnull3d_native.so'];
rmSync(UNPACKED, { recursive: true, force: true });

function requireFile(path: string, message: string): void {
	if (!existsSync(path)) throw new Error(`${message}: ${path}`);
}

if (!existsSync(JSC_LIB)) {
	throw new Error(
		`missing ${JSC_LIB}; run bench/native-h2/jsc-choice/scripts/build-webkit.sh first`,
	);
}
const digest = createHash('sha256')
	.update(new Uint8Array(await Bun.file(JSC_LIB).arrayBuffer()))
	.digest('hex');
if (digest !== JSC_SHA256) {
	throw new Error(
		`${JSC_LIB} has SHA-256 ${digest}, expected the pinned WebKitGTK 2.54.5 build ${JSC_SHA256}`,
	);
}

const native = await buildNative({ android: true });
console.log(`core library: ${native.path}`);

await run([
	join(ANDROID, 'gradlew'),
	'--no-daemon',
	'-p',
	ANDROID,
	':lib:assembleDebug',
	':app:assembleDebug',
]);

requireFile(AAR, 'the Gradle build wrote no AAR');
requireFile(APK, 'the Gradle build wrote no smoke APK');

mkdirSync(UNPACKED, { recursive: true });
await run([
	'unzip',
	'-q',
	AAR,
	...LIBRARIES.map((name) => `jni/arm64-v8a/${name}`),
	'-d',
	UNPACKED,
]);

const tools = ndkTools();
for (const name of LIBRARIES) {
	const path = join(UNPACKED, 'jni/arm64-v8a', name);
	requireFile(path, 'the AAR lacks a native library');
	await checkAlignment(tools, path);
}

const apkEntries = Bun.spawnSync(['unzip', '-Z1', APK]);
if (apkEntries.exitCode !== 0) {
	throw new Error(`cannot list the APK: ${apkEntries.stderr.toString()}`);
}
const listed = apkEntries.stdout.toString();
for (const name of LIBRARIES) {
	const entry = `lib/arm64-v8a/${name}`;
	if (!listed.split('\n').includes(entry)) throw new Error(`the APK lacks ${entry}`);
}
if (!listed.includes('assets/smoke-start.js') || !listed.includes('assets/smoke-finish.js')) {
	throw new Error('the APK lacks the smoke scripts');
}

console.log(
	`AAR: ${AAR} (${(Bun.file(AAR).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		`APK: ${APK} (${(Bun.file(APK).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		'android libraries: 16 KB page alignment holds',
);
