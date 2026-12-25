// The Android library dependency, the local Maven repository that holds it before publication, and
// the Gradle build that makes the app's APK or AAB.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { requireAndroid } from './project.js';

/** The Maven group and artifact of the null3D Android library. */
export const LIBRARY_GROUP = 'dev.null3d';
export const LIBRARY_ARTIFACT = 'null3d-android';

/**
 * The version that app/build.gradle names in its null3D Android library dependency.
 *
 * @param {string} text
 */
export function libraryVersionFromGradle(text) {
	const found = /implementation\s*(?:\(\s*)?['"]dev\.null3d:null3d-android:([^'"]+)['"]/.exec(text);
	if (!found?.[1])
		throw new Error(
			'android/app/build.gradle has no dependency on dev.null3d:null3d-android with a literal version',
		);
	return found[1];
}

/**
 * The application id that app/build.gradle gives the app.
 *
 * @param {string} text
 */
export function applicationIdFromGradle(text) {
	const found = /applicationId\s*(?:=\s*)?['"]([^'"]+)['"]/.exec(text);
	if (!found?.[1]) throw new Error('android/app/build.gradle has no literal applicationId');
	return found[1];
}

/**
 * Reads the application id from the project's Android app.
 *
 * @param {string} root
 */
export function applicationIdOf(root) {
	const paths = requireAndroid(root);
	return applicationIdFromGradle(readFileSync(join(paths.app, 'build.gradle'), 'utf8'));
}

/**
 * The AAR that holds the Android library. `NULL3D_ANDROID_AAR` names one directly. Otherwise the
 * command looks in the null3D checkout that holds the project, for the library that its build
 * script wrote. Until the library is published, one of these two supplies it.
 *
 * @param {{ root: string, abi: string, release?: boolean }} options
 */
export function findAndroidAar({ root, abi, release = false }) {
	const named = process.env.NULL3D_ANDROID_AAR;
	if (named) {
		const path = resolve(named);
		if (!existsSync(path))
			throw new Error(`NULL3D_ANDROID_AAR names ${path}, which does not exist`);
		return path;
	}
	let folder = root;
	for (;;) {
		const build = join(folder, 'platforms/android/lib/build.gradle');
		if (existsSync(build)) {
			const outputs = join(folder, 'platforms/android/lib/build/outputs/aar');
			const debug = join(outputs, 'lib-debug.aar');
			const published = join(outputs, 'lib-release.aar');
			if (release) {
				if (existsSync(published)) return published;
				if (existsSync(debug)) {
					console.warn(
						'warning: the checkout has no release library AAR; the release app uses lib-debug.aar',
					);
					return debug;
				}
			} else {
				if (existsSync(debug)) return debug;
				if (existsSync(published)) return published;
			}
			throw new Error(
				`the Android library for ${abi} is not built in this checkout yet. Run bun tools/native/build-android-lib.ts --abi ${abi} in ${folder} first, or set NULL3D_ANDROID_AAR to a built AAR.`,
			);
		}
		const parent = dirname(folder);
		if (parent === folder) break;
		folder = parent;
	}
	throw new Error(
		`no Android library AAR is available. Until @null3d/cli publishes the library, build one in a null3D checkout and set NULL3D_ANDROID_AAR to its path.`,
	);
}

/**
 * Extracts the engine's native library for one ABI from the AAR, for the native sketch build to
 * name as the engine's core module.
 *
 * @param {{ aar: string, abi: string, outFolder: string }} options
 */
export function extractNativeLibrary({ aar, abi, outFolder }) {
	const entry = `jni/${abi}/libnull3d_native.so`;
	const result = spawnSync('unzip', ['-p', aar, entry], {
		maxBuffer: 128 * 1024 * 1024,
	});
	if (result.error) throw new Error(`cannot run unzip: ${result.error.message}`);
	if (result.status !== 0 || result.stdout.length === 0)
		throw new Error(`the Android library AAR ${aar} has no ${entry} for ${abi}`);
	mkdirSync(outFolder, { recursive: true });
	const out = join(outFolder, 'libnull3d_native.so');
	writeFileSync(out, result.stdout);
	return out;
}

/**
 * Writes the AAR into a local Maven repository under the library's coordinate, so a developer app
 * resolves it from the version number in its Gradle build. The POM lists no dependencies: the
 * library compiles against OkHttp only as an optional network client, so an offline app pulls none.
 * An app that needs network fetch adds OkHttp and the INTERNET permission to its own build.
 *
 * @param {{ aar: string, version: string, maven: string }} options
 */
export function seedMavenRepository({ aar, version, maven }) {
	const folder = join(maven, ...LIBRARY_GROUP.split('.'), LIBRARY_ARTIFACT, version);
	mkdirSync(folder, { recursive: true });
	const artifact = join(folder, `${LIBRARY_ARTIFACT}-${version}.aar`);
	copyFileSync(aar, artifact);
	writeFileSync(
		join(folder, `${LIBRARY_ARTIFACT}-${version}.pom`),
		`<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${LIBRARY_GROUP}</groupId>
  <artifactId>${LIBRARY_ARTIFACT}</artifactId>
  <version>${version}</version>
  <packaging>aar</packaging>
</project>
`,
	);
	return { folder, artifact, root: maven };
}

/** The Java and Android SDK folders that Gradle needs, from the environment or the usual places. */
export function gradleEnvironment() {
	const env = { ...process.env };
	if (!env.JAVA_HOME) {
		const candidates = [
			'/opt/homebrew/opt/openjdk@17',
			'/usr/local/opt/openjdk@17',
			'/Applications/Android Studio.app/Contents/jbr/Contents/Home',
			join(homedir(), 'Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home'),
		];
		const found = candidates.find((folder) => existsSync(join(folder, 'bin/java')));
		if (found) env.JAVA_HOME = found;
	}
	if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
		const candidates = [
			join(homedir(), 'Library/Android/sdk'),
			join(homedir(), 'Android/Sdk'),
			'/opt/android-sdk',
		];
		const found = candidates.find((folder) => existsSync(join(folder, 'platforms')));
		if (found) env.ANDROID_HOME = found;
	}
	if (env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
	if (!env.JAVA_HOME) {
		const java = spawnSync('java', ['-version'], { stdio: 'ignore' });
		if (java.error)
			throw new Error(
				'Java 17 is needed for the Android build. Install JDK 17 or set JAVA_HOME to it.',
			);
	}
	if (!env.ANDROID_HOME)
		throw new Error(
			'the Android SDK is needed for the Android build. Install it with Android Studio, or set ANDROID_HOME.',
		);
	return env;
}

/**
 * Runs the app's Gradle build. `release` builds the AAB; otherwise it builds the debug APK.
 *
 * @param {{ root: string, abi: string, maven: string, release: boolean }} options
 */
export async function runGradle({ root, abi, maven, release }) {
	const paths = requireAndroid(root);
	const env = gradleEnvironment();
	const args = [
		'--no-daemon',
		'--console=plain',
		'-p',
		paths.android,
		`-Pnull3dAbi=${abi}`,
		`-Pnull3dAndroidRepo=${maven}`,
		release ? ':app:bundleRelease' : ':app:assembleDebug',
	];
	const child = spawn(paths.gradle, args, { cwd: root, env, stdio: 'inherit' });
	const code = await new Promise((resolveCode, reject) => {
		child.once('error', reject);
		child.once('close', (status) => resolveCode(status ?? 1));
	});
	if (code !== 0) throw new Error(`the Android Gradle build failed with exit code ${code}`);
	return release ? paths.aab : paths.apk;
}

/**
 * Makes the library available in the local Maven repository and returns the AAR, the extracted
 * native library, and the repository folder.
 *
 * @param {{ root: string, abi: string, release?: boolean }} options
 */
export function prepareAndroidDependency({ root, abi, release = false }) {
	const paths = requireAndroid(root);
	const aar = findAndroidAar({ root, abi, release });
	const nativeLibrary = extractNativeLibrary({
		aar,
		abi,
		outFolder: join(paths.library, abi),
	});
	const version = libraryVersionFromGradle(readFileSync(join(paths.app, 'build.gradle'), 'utf8'));
	seedMavenRepository({ aar, version, maven: paths.maven });
	return { aar, nativeLibrary, maven: paths.maven, version };
}
