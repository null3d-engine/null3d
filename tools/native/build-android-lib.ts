// Builds the Android library (AAR) and the smoke app (APK), with the Rust core, the chosen
// JavaScriptCore library and the shared C++ host. Pass --live to build the live app's APK too.
// Run from the repository root:
//   bun tools/native/build-android-lib.ts [--live]
//
// libjsc.so comes from bench/native-h2/jsc-choice/scripts/build-webkit.sh and is not in git. The
// script checks its pinned SHA-256, the packaged libraries' hashes and contents, and Google Play's
// full 16 KB memory page rule for every library in the AAR and the APK.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AndroidAbi, buildNative, parseAndroidAbi, run } from '../build-native';
import {
	checkLibraryPageSize,
	findZipalign,
	readZipEntries,
	readZipEntryBytes,
} from '../lib/native-16kb';
import {
	androidCxxShared,
	androidDawnOutputDir,
	prepareDawn,
	writeDawnNotices,
} from '../lib/native-dawn';
import { buildNativeDecoders } from '../lib/native-decoders';
import { checkNoMachineFolders, rustMachine } from '../lib/rust-remap';

const ROOT = join(import.meta.dir, '../..');
const ANDROID = join(ROOT, 'platforms/android');
const WITH_LIVE = process.argv.includes('--live');
const LIVE_APK = join(ANDROID, 'live/build/outputs/apk/debug/live-debug.apk');
const JSC_DIR = join(ROOT, 'bench/native-h2/jsc-choice/engines/webkit2545');
const JSC_SHA256: Readonly<Record<AndroidAbi, string>> = {
	'arm64-v8a': 'f62746b72b84d5dfae36ff6c3e0db945cb863e5c87dbee0c3866d1bfb1410862',
	x86_64: '43043ae957136bb3ead7fc313b4b11c18dd205472082262ee48eb2290474af36',
};
const abiFlag = process.argv.indexOf('--abi');
if (abiFlag !== -1 && process.argv[abiFlag + 1] === undefined)
	throw new Error('--abi needs an Android ABI');
const ABI = parseAndroidAbi(abiFlag === -1 ? undefined : process.argv[abiFlag + 1]);
const JSC_LIB = join(JSC_DIR, 'jniLibs', ABI, 'libjsc.so');
const AAR = join(ANDROID, 'lib/build/outputs/aar/lib-debug.aar');
const APK = join(ANDROID, 'app/build/outputs/apk/debug/app-debug.apk');
const REQUIRED_LIBRARIES = [
	'libnative_host.so',
	'libjsc.so',
	'libnull3d_native.so',
	'libwebgpu_dawn.so',
	'libc++_shared.so',
];

function requireFile(path: string, message: string): void {
	if (!existsSync(path)) throw new Error(`${message}: ${path}`);
}

function hashBytes(bytes: Uint8Array): string {
	return createHash('sha256')
		.update(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
		.digest('hex');
}

if (!existsSync(JSC_LIB)) {
	throw new Error(
		`missing ${JSC_LIB}; run bench/native-h2/jsc-choice/scripts/build-webkit.sh first`,
	);
}
const digest = hashBytes(readFileSync(JSC_LIB));
if (digest !== JSC_SHA256[ABI]) {
	throw new Error(
		`${JSC_LIB} has SHA-256 ${digest}, expected the pinned WebKitGTK 2.54.5 build ${JSC_SHA256[ABI]}`,
	);
}

const native = await buildNative({ android: true, abi: ABI });
console.log(`core library: ${native.path}`);
const decoders = await buildNativeDecoders({ target: 'android', abi: ABI });
console.log(`decoder library: ${decoders.library}`);
const dawn = await prepareDawn('android', ABI);
console.log(`dawn library: ${dawn.library}`);
const dawnNoticesDir = join(androidDawnOutputDir(ABI), 'notices');
const dawnNotices = writeDawnNotices('android', dawn, dawnNoticesDir, ABI);
const cxxShared = androidCxxShared(ABI);
if (hashBytes(readFileSync(cxxShared.path)) !== cxxShared.sha256) {
	throw new Error(
		`${cxxShared.path} has SHA-256 ${hashBytes(readFileSync(cxxShared.path))}, expected the NDK runtime ${cxxShared.sha256}`,
	);
}

await run([
	join(ANDROID, 'gradlew'),
	'--no-daemon',
	'-p',
	ANDROID,
	`-Pnull3dAbi=${ABI}`,
	`-Pnull3dJscDir=${JSC_DIR}`,
	`-Pnull3dNativeLib=${native.path}`,
	`-Pnull3dDecodersLib=${decoders.library}`,
	`-Pnull3dDawnLib=${dawn.library}`,
	`-Pnull3dDawnInclude=${dawn.include_dir}`,
	`-Pnull3dDawnNoticesDir=${dawnNoticesDir}`,
	`-Pnull3dCxxSharedLib=${cxxShared.path}`,
	':lib:assembleDebug',
	':app:assembleDebug',
	...(WITH_LIVE ? [':live:assembleDebug'] : []),
]);

requireFile(AAR, 'the Gradle build wrote no AAR');
requireFile(APK, 'the Gradle build wrote no smoke APK');
if (WITH_LIVE) requireFile(LIVE_APK, 'the Gradle build wrote no live APK');

const remap = rustMachine(ROOT);
const aarBytes = readFileSync(AAR);
const aarEntries = readZipEntries(aarBytes);
const aarLibraries = new Map<string, string>();
for (const entry of aarEntries) {
	if (!/^jni\/[^/]+\/[^/]+\.so$/.test(entry.name)) continue;
	const bytes = readZipEntryBytes(aarBytes, entry);
	const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
	if (aarLibraries.has(name)) throw new Error(`the AAR holds two ${name} libraries`);
	checkLibraryPageSize(`AAR ${entry.name}`, bytes);
	checkNoMachineFolders(bytes, remap.folders, `AAR ${entry.name}`);
	const hash = hashBytes(bytes);
	if (name === 'libjsc.so' && hash !== JSC_SHA256[ABI]) {
		throw new Error(
			`the AAR's libjsc.so has SHA-256 ${hash}, expected the pinned WebKitGTK 2.54.5 build ${JSC_SHA256[ABI]}`,
		);
	}
	if (name === 'libwebgpu_dawn.so' && hash !== dawn.library_sha256) {
		throw new Error(
			`the AAR's libwebgpu_dawn.so has SHA-256 ${hash}, expected the pinned Dawn build ${dawn.library_sha256}`,
		);
	}
	aarLibraries.set(name, hash);
}
for (const name of REQUIRED_LIBRARIES) {
	if (!aarLibraries.has(name)) throw new Error(`the AAR lacks ${name}`);
}

const noticeChecks: [string, string][] = [
	['assets/DAWN-NOTICES.txt', dawnNotices.notice],
	['assets/dawn-build-manifest.json', dawnNotices.manifest],
];
function checkZipEntry(
	label: string,
	entries: ReturnType<typeof readZipEntries>,
	bytes: Buffer,
	name: string,
	expectedPath: string,
): void {
	const entry = entries.find((item) => item.name === name);
	if (entry === undefined) throw new Error(`${label} lacks ${name}`);
	const actual = readZipEntryBytes(bytes, entry);
	const expected = readFileSync(expectedPath);
	if (!actual.equals(expected)) {
		throw new Error(`${label} ${name} differs from ${expectedPath}`);
	}
}
for (const [name, path] of noticeChecks) {
	checkZipEntry('the AAR', aarEntries, aarBytes, name, path);
}

const zipalign = findZipalign();
if (zipalign === null) {
	throw new Error('zipalign was not found under the Android SDK build-tools');
}

/** Checks one APK's libraries, notices and stored library alignment, and returns its libraries. */
function checkApk(
	label: string,
	path: string,
	requiredAssets: readonly string[],
): Map<string, string> {
	const bytes = readFileSync(path);
	const entries = readZipEntries(bytes);
	const libraries = new Map<string, string>();
	for (const entry of entries) {
		if (!/^lib\/[^/]+\/[^/]+\.so$/.test(entry.name)) continue;
		const content = readZipEntryBytes(bytes, entry);
		const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
		if (libraries.has(name)) throw new Error(`${label} holds two ${name} libraries`);
		checkLibraryPageSize(`${label} ${entry.name}`, content);
		checkNoMachineFolders(content, remap.folders, `${label} ${entry.name}`);
		const hash = hashBytes(content);
		if (name === 'libjsc.so' && hash !== JSC_SHA256[ABI]) {
			throw new Error(
				`${label}'s libjsc.so has SHA-256 ${hash}, expected the pinned WebKitGTK 2.54.5 build ${JSC_SHA256[ABI]}`,
			);
		}
		if (name === 'libwebgpu_dawn.so' && hash !== dawn.library_sha256) {
			throw new Error(
				`${label}'s libwebgpu_dawn.so has SHA-256 ${hash}, expected the pinned Dawn build ${dawn.library_sha256}`,
			);
		}
		const packaged = aarLibraries.get(name);
		if (packaged === undefined) throw new Error(`${label} packs ${name}, which the AAR lacks`);
		if (packaged !== hash) throw new Error(`${label}'s ${name} differs from the AAR's copy`);
		libraries.set(name, hash);
	}
	for (const name of aarLibraries.keys()) {
		if (!libraries.has(name)) throw new Error(`${label} lacks ${name}`);
	}
	for (const [name, expected] of noticeChecks) {
		checkZipEntry(label, entries, bytes, name, expected);
	}
	const assetNames = new Set(entries.map((entry) => entry.name));
	for (const asset of requiredAssets) {
		if (!assetNames.has(asset)) throw new Error(`${label} lacks ${asset}`);
	}
	const aligned = Bun.spawnSync([zipalign as string, '-c', '-P', '16', '4', path]);
	if (aligned.exitCode !== 0) {
		throw new Error(
			`${label} libraries are not stored at 16 KB offsets: ${aligned.stderr.toString().trim()}`,
		);
	}
	return libraries;
}

checkApk('the APK', APK, ['assets/smoke-start.js', 'assets/smoke-finish.js', 'assets/worker.js']);
if (WITH_LIVE) checkApk('the live APK', LIVE_APK, []);

console.log(
	`AAR: ${AAR} (${(Bun.file(AAR).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		`APK: ${APK} (${(Bun.file(APK).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		`android libraries: ${aarLibraries.size} checked; 16 KB page rule, hashes and APK alignment hold`,
);
