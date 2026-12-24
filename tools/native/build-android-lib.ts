// Builds the Android library (AAR) and the smoke app (APK), with the Rust core, the chosen
// JavaScriptCore library and the shared C++ host. Pass --live to build the live app's APK too, and
// --test to run the unit tests of the Java code as well. Run from the repository root:
//   bun tools/native/build-android-lib.ts [--live] [--test]
//
// libjsc.so comes from bench/native-h2/jsc-choice/scripts/build-webkit.sh and is not in git. The
// script checks its pinned SHA-256, the packaged libraries' hashes and contents, and Google Play's
// full 16 KB memory page rule for every library in the AAR and the APK. It also searches the AAR and
// each app for private data of this computer. It stops for the path of a home folder, and warns of a
// name or a mail address, which a game can hold on purpose.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ANDROID_TARGETS, buildNative, ndkTools, parseAndroidAbi, run } from '../build-native';
import { storeFilterProblems } from '../lib/android-store';
import { checkJscExports, verifyJscBuild } from '../lib/jsc-build';
import {
	checkLibraryPageSize,
	findBuildTool,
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
import { OKHTTP_NOTICES } from '../lib/native-okhttp';
import { buildNativeReplay } from '../lib/native-replay';
import { refreshScene, SCENE_RECORD, STAGED_SCENE, sceneFiles } from '../lib/native-scene';
import { SOUND_NOTICES } from '../lib/native-sound';
import { refusePrivateData } from '../lib/private-data';
import { checkNoMachineFolders, rustMachine } from '../lib/rust-remap';

const ROOT = join(import.meta.dir, '../..');
const ANDROID = join(ROOT, 'platforms/android');
const WITH_LIVE = process.argv.includes('--live');
const WITH_TESTS = process.argv.includes('--test');
const WITH_LABEL_TIMING = process.argv.includes('--label-timing');
const PREPARE_ONLY = process.argv.includes('--prepare-only');
const REUSE_NATIVE = process.argv.includes('--reuse-native');
const LIVE_APK = join(ANDROID, 'live/build/outputs/apk/debug/live-debug.apk');
const JSC_DIR = join(ROOT, 'bench/native-h2/jsc-choice/engines/webkit2545');
if (PREPARE_ONLY && (REUSE_NATIVE || WITH_LIVE)) {
	throw new Error('--prepare-only cannot be combined with --reuse-native or --live');
}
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
const jsc = verifyJscBuild({
	root: ROOT,
	abi: ABI,
	library: JSC_LIB,
	manifestPath: join(JSC_DIR, 'build-manifest.json'),
});
console.log(`libjsc.so: ${jsc.sha256} (${jsc.builderOs})`);
checkJscExports(JSC_LIB, ROOT, ndkTools());

function reusedFile(path: string, message: string): string {
	requireFile(path, message);
	return path;
}

const nativePath = REUSE_NATIVE
	? reusedFile(
			join(ROOT, `target/${ANDROID_TARGETS[ABI]}/release/libnull3d_native.so`),
			'--reuse-native needs the prepared native core library',
		)
	: (await buildNative({ android: true, abi: ABI })).path;
console.log(`core library: ${nativePath}`);
const decodersLibrary = REUSE_NATIVE
	? reusedFile(
			join(ROOT, `target/native-decoders/build/android-${ABI}/libnull3d_decoders.a`),
			'--reuse-native needs the prepared decoder library',
		)
	: (await buildNativeDecoders({ target: 'android', abi: ABI })).library;
console.log(`decoder library: ${decodersLibrary}`);
const replayLibrary = REUSE_NATIVE
	? reusedFile(
			join(ROOT, `target/${ANDROID_TARGETS[ABI]}/release/libnull3d_replay.a`),
			'--reuse-native needs the prepared replay library',
		)
	: (await buildNativeReplay({ target: 'android', abi: ABI })).library;
console.log(`replay library: ${replayLibrary}`);
const dawn = await prepareDawn('android', ABI);
console.log(`dawn library: ${dawn.library}`);
// The host sets these settings by name, and the library ignores a name that it does not know.
for (const setting of [
	'use_spirv_reconvergence_mode',
	'vulkan_relax_max_inter_stage_shader_variables',
	'vulkan_use_dynamic_rendering',
]) {
	if (!readFileSync(dawn.library).includes(`\0${setting}\0`)) {
		throw new Error(
			`the Dawn library has no setting named ${setting}; update the names in webgpu_bridge.cpp and here`,
		);
	}
}
const dawnNoticesDir = join(androidDawnOutputDir(ABI), 'notices');
const dawnNotices = writeDawnNotices('android', dawn, dawnNoticesDir, ABI);
copyFileSync(SOUND_NOTICES, join(dawnNoticesDir, basename(SOUND_NOTICES)));
copyFileSync(OKHTTP_NOTICES, join(dawnNoticesDir, basename(OKHTTP_NOTICES)));
const cxxShared = androidCxxShared(ABI);
if (hashBytes(readFileSync(cxxShared.path)) !== cxxShared.sha256) {
	throw new Error(
		`${cxxShared.path} has SHA-256 ${hashBytes(readFileSync(cxxShared.path))}, expected the NDK runtime ${cxxShared.sha256}`,
	);
}
if (PREPARE_ONLY) {
	console.log(`prepared core library: ${nativePath}`);
	console.log(`prepared decoder library: ${decodersLibrary}`);
	console.log(`prepared replay library: ${replayLibrary}`);
	console.log(`prepared dawn library: ${dawn.library}`);
	process.exit(0);
}

const sceneFolder = join(ROOT, STAGED_SCENE);
if (WITH_LIVE) {
	const scene = await refreshScene(ROOT, sceneFolder, nativePath, (args, environment) =>
		run([process.execPath, ...args], environment),
	);
	console.log(`scene: ${scene.files}`);
}

await run([
	join(ANDROID, 'gradlew'),
	'--no-daemon',
	'-p',
	ANDROID,
	`-Pnull3dAbi=${ABI}`,
	`-Pnull3dJscDir=${JSC_DIR}`,
	`-Pnull3dNativeLib=${nativePath}`,
	`-Pnull3dDecodersLib=${decodersLibrary}`,
	`-Pnull3dReplayLib=${replayLibrary}`,
	`-Pnull3dDawnLib=${dawn.library}`,
	`-Pnull3dDawnInclude=${dawn.include_dir}`,
	`-Pnull3dDawnNoticesDir=${dawnNoticesDir}`,
	`-Pnull3dCxxSharedLib=${cxxShared.path}`,
	`-Pnull3dLabelTiming=${WITH_LABEL_TIMING ? '1' : '0'}`,
	':lib:assembleDebug',
	':app:assembleDebug',
	...(WITH_LIVE ? [':live:assembleDebug'] : []),
	...(WITH_TESTS ? [':lib:testDebugUnitTest'] : []),
	...(WITH_TESTS && WITH_LIVE ? [':live:testDebugUnitTest'] : []),
]);

requireFile(AAR, 'the Gradle build wrote no AAR');
requireFile(APK, 'the Gradle build wrote no smoke APK');
if (WITH_LIVE) requireFile(LIVE_APK, 'the Gradle build wrote no live APK');

const remap = rustMachine(ROOT);

/**
 * Checks one packed library's page size, its pinned bytes and that it holds no folder of this
 * machine, and returns its hash. Dawn comes ready-made from a release that names the folders of its
 * own build, which can have this machine's names, so its pinned hash takes the folder check's place.
 */
function checkLibrary(label: string, name: string, bytes: Uint8Array): string {
	checkLibraryPageSize(`${label} ${name}`, bytes);
	const hash = hashBytes(bytes);
	if (name === 'libjsc.so' && hash !== jsc.sha256)
		throw new Error(`${label}'s libjsc.so has SHA-256 ${hash}, expected ${jsc.sha256}`);
	if (name === 'libwebgpu_dawn.so') {
		if (hash !== dawn.library_sha256)
			throw new Error(
				`${label}'s libwebgpu_dawn.so has SHA-256 ${hash}, expected the pinned Dawn build ${dawn.library_sha256}`,
			);
	} else checkNoMachineFolders(bytes, remap.folders, `${label} ${name}`);
	return hash;
}

/** Searches a package for private data. The Dawn library is left out by its pinned hash, as above. */
function searchPackage(label: string, bytes: Buffer): void {
	console.log(
		refusePrivateData(label, bytes, { pinned: new Set([dawn.library_sha256]), warn: console.warn }),
	);
}

const aarBytes = readFileSync(AAR);
searchPackage('the AAR', aarBytes);
const aarEntries = readZipEntries(aarBytes);
const aarLibraries = new Map<string, string>();
for (const entry of aarEntries) {
	if (!/^jni\/[^/]+\/[^/]+\.so$/.test(entry.name)) continue;
	const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
	if (aarLibraries.has(name)) throw new Error(`the AAR holds two ${name} libraries`);
	aarLibraries.set(name, checkLibrary('the AAR', name, readZipEntryBytes(aarBytes, entry)));
}
for (const name of REQUIRED_LIBRARIES) {
	if (!aarLibraries.has(name)) throw new Error(`the AAR lacks ${name}`);
}

const noticeChecks: [string, string][] = [
	['assets/DAWN-NOTICES.txt', dawnNotices.notice],
	['assets/dawn-build-manifest.json', dawnNotices.manifest],
	[`assets/${basename(SOUND_NOTICES)}`, SOUND_NOTICES],
	[`assets/${basename(OKHTTP_NOTICES)}`, OKHTTP_NOTICES],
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

function buildTool(name: 'zipalign' | 'aapt2'): string {
	const path = findBuildTool(name);
	if (path === null) throw new Error(`${name} was not found under the Android SDK build-tools`);
	return path;
}
const zipalign = buildTool('zipalign');
const aapt2 = buildTool('aapt2');

/**
 * Checks one APK's libraries, notices, stored library alignment and the features that its manifest
 * asks for, that it packs each file of the scene in `assetFolder` unchanged, and that it holds no
 * path of this computer's home folder. Returns its libraries.
 */
function checkApk(
	label: string,
	path: string,
	requiredAssets: readonly string[],
	assetFolder?: string,
): Map<string, string> {
	const bytes = readFileSync(path);
	searchPackage(label, bytes);
	const entries = readZipEntries(bytes);
	const libraries = new Map<string, string>();
	for (const entry of entries) {
		if (!/^lib\/[^/]+\/[^/]+\.so$/.test(entry.name)) continue;
		const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
		if (libraries.has(name)) throw new Error(`${label} holds two ${name} libraries`);
		const hash = checkLibrary(label, name, readZipEntryBytes(bytes, entry));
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
	if (assetFolder !== undefined)
		for (const asset of [...sceneFiles(assetFolder), SCENE_RECORD])
			checkZipEntry(label, entries, bytes, `assets/${asset}`, join(assetFolder, asset));
	const aligned = Bun.spawnSync([zipalign, '-c', '-P', '16', '4', path]);
	if (aligned.exitCode !== 0) {
		throw new Error(
			`${label} libraries are not stored at 16 KB offsets: ${aligned.stderr.toString().trim()}`,
		);
	}
	const badging = Bun.spawnSync([aapt2, 'dump', 'badging', path]);
	if (badging.exitCode !== 0)
		throw new Error(`aapt2 cannot read ${label}: ${badging.stderr.toString().trim()}`);
	const filters = storeFilterProblems(badging.stdout.toString());
	if (filters.length) throw new Error(`${label}'s manifest: ${filters.join('; ')}`);
	return libraries;
}

checkApk('the APK', APK, ['assets/smoke-start.js', 'assets/smoke-finish.js', 'assets/worker.js']);
if (WITH_LIVE) checkApk('the live APK', LIVE_APK, [], sceneFolder);

console.log(
	`AAR: ${AAR} (${(Bun.file(AAR).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		`APK: ${APK} (${(Bun.file(APK).size / (1024 * 1024)).toFixed(1)} MB)\n` +
		`android libraries: ${aarLibraries.size} checked; 16 KB page rule, hashes, APK alignment and store filters hold`,
);
