import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError } from '../args.js';
import { createProject } from '../create.js';
import { VERSION } from '../version.js';
import { parseBuildArgs } from './build.js';
import { PUSH_ASSETS_SCRIPT, pushAssets, reloadApp, reloadProblem } from './device.js';
import {
	applicationIdOf,
	findAndroidAar,
	libraryVersionFromGradle,
	seedMavenRepository,
} from './gradle.js';
import {
	gradleUsesOkhttp,
	OKHTTP_NOTICE_FILE,
	OKHTTP_NOTICES,
	stageOkhttpNotices,
} from './okhttp.js';
import { addAndroid, androidAppId, projectShowsScore, sketchPath } from './project.js';
import { parseRunArgs } from './run.js';
import { buildNativeSketch } from './sketch.js';

const roots: string[] = [];
const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

function tempRoot() {
	const root = mkdtempSync(join(tmpdir(), 'null3d-android-'));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(template: 'empty' | 'game' | 'product' = 'empty') {
	const root = join(tempRoot(), 'my-game');
	createProject({ dir: root, template, version: VERSION });
	return root;
}

describe('add android', () => {
	it('writes the app folder with the project id and version, and keeps generated files out of git', () => {
		const root = project('empty');
		const written = addAndroid({ root });
		expect(written.appId).toBe('dev.null3d.mygame');

		const build = readFileSync(join(written.android, 'app/build.gradle'), 'utf8');
		expect(build).toContain("applicationId 'dev.null3d.mygame'");
		expect(build).toContain(`implementation 'dev.null3d:null3d-android:${VERSION}'`);
		expect(readFileSync(join(written.android, 'settings.gradle'), 'utf8')).toContain(
			"rootProject.name = 'my-game'",
		);
		expect(
			readFileSync(join(written.android, 'app/src/main/res/values/strings.xml'), 'utf8'),
		).toContain('<string name="app_name">my-game</string>');
		expect(existsSync(join(written.android, '.gitignore'))).toBe(true);
		expect(existsSync(join(written.android, 'gradlew'))).toBe(true);
		expect(existsSync(join(written.android, 'gradle/wrapper/gradle-wrapper.jar'))).toBe(true);
		for (const file of [
			'app/build.gradle',
			'app/src/main/AndroidManifest.xml',
			'app/src/main/java/dev/null3d/app/MainActivity.java',
		]) {
			expect(readFileSync(join(written.android, file), 'utf8')).not.toContain('{{');
		}
	});

	it('keeps the template app offline: no INTERNET permission and no OkHttp', () => {
		const root = project('empty');
		const written = addAndroid({ root });
		const manifest = readFileSync(written.manifest, 'utf8');
		const gradle = readFileSync(join(written.app, 'build.gradle'), 'utf8');
		expect(manifest).not.toContain('android.permission.INTERNET');
		expect(gradle.toLowerCase()).not.toContain('okhttp');
	});

	it('copies the OkHttp notices only when the app build names OkHttp', () => {
		const root = project('empty');
		const written = addAndroid({ root });
		expect(stageOkhttpNotices({ app: written.app, assets: written.assets })).toBe(false);
		expect(existsSync(join(written.assets, OKHTTP_NOTICE_FILE))).toBe(false);
		const file = join(written.app, 'build.gradle');
		writeFileSync(
			file,
			readFileSync(file, 'utf8').replace(
				`implementation 'dev.null3d:null3d-android:${VERSION}'`,
				`implementation 'dev.null3d:null3d-android:${VERSION}'\n    implementation 'com.squareup.okhttp3:okhttp:4.12.0'`,
			),
		);
		expect(gradleUsesOkhttp(readFileSync(file, 'utf8'))).toBe(true);
		expect(stageOkhttpNotices({ app: written.app, assets: written.assets })).toBe(true);
		const canonical = readFileSync(
			join(REPO_ROOT, 'native/third_party/okhttp/OKHTTP-NOTICES.txt'),
			'utf8',
		);
		expect(readFileSync(OKHTTP_NOTICES, 'utf8')).toBe(canonical);
		expect(readFileSync(join(written.assets, OKHTTP_NOTICE_FILE), 'utf8')).toBe(canonical);
	});

	it('writes no score view for an empty or product project', () => {
		for (const template of ['empty', 'product'] as const) {
			const root = project(template);
			expect(projectShowsScore(root)).toBe(false);
			const written = addAndroid({ root });
			const activity = readFileSync(written.activity, 'utf8');
			expect(activity).not.toContain('scoreView = new TextView');
			expect(activity).toContain('addOverlayView(view, touchable)');
		}
	});

	it('gives the game project a native score view over the scene', () => {
		const root = project('game');
		expect(projectShowsScore(root)).toBe(true);
		const written = addAndroid({ root });
		const activity = readFileSync(written.activity, 'utf8');
		expect(activity).toContain('scoreView = new TextView(this);');
		expect(activity).toContain('scoreView.setText("Gems: " + String.valueOf(value));');
		expect(activity).toContain('"status_bar_height"');
		expect(activity).toContain('sceneView.addOverlayView(');
		expect(activity).toContain('"score".equals(name)');
		expect(activity).toContain('DebugAssets.directory(getApplicationInfo().flags, getFilesDir())');
		expect(activity).toContain('DebugAssets.captureFile(');
		expect(activity).toContain('"null3d_capture"');
		expect(activity).toContain(
			'new NativeHost(this, captureFile != null ? 1.5f : 0f, assetDirectory)',
		);
	});

	it('writes once and leaves the developer’s edits alone', () => {
		const root = project('empty');
		const written = addAndroid({ root });
		const manifest = join(written.android, 'app/src/main/AndroidManifest.xml');
		const edit = `${readFileSync(manifest, 'utf8')}\n<!-- my edit -->\n`;
		writeFileSync(manifest, edit);
		expect(() => addAndroid({ root })).toThrow('already exists');
		expect(readFileSync(manifest, 'utf8')).toBe(edit);
	});

	it('makes a valid application id from any project name', () => {
		expect(androidAppId('My Game!')).toBe('dev.null3d.mygame');
		expect(androidAppId('123')).toBe('dev.null3d.app123');
		expect(androidAppId('--')).toBe('dev.null3d.project');
	});
});

describe('the Android command options', () => {
	it('reads build options, with a debug APK by default', () => {
		expect(parseBuildArgs([])).toEqual({
			abi: 'arm64-v8a',
			release: false,
			sketch: 'src/sketch.ts',
			shaderList: undefined,
			help: false,
		});
		expect(parseBuildArgs(['--release', '--abi', 'x86_64'])).toMatchObject({
			abi: 'x86_64',
			release: true,
		});
		expect(() => parseBuildArgs(['--abi', 'mips'])).toThrow(UsageError);
	});

	it('reads run options, with watching on by default', () => {
		expect(parseRunArgs([])).toMatchObject({ watch: true, abi: undefined });
		expect(parseRunArgs(['--serial', 'emulator-5584', '--no-watch'])).toMatchObject({
			serial: 'emulator-5584',
			watch: false,
		});
		expect(() => parseRunArgs(['--abi', 'mips'])).toThrow(UsageError);
	});
});

describe('the local Android library repository', () => {
	it('writes the AAR under its Maven coordinate', () => {
		const root = tempRoot();
		const aar = join(root, 'lib-debug.aar');
		writeFileSync(aar, 'aar');
		const maven = join(root, 'maven');
		const { artifact } = seedMavenRepository({ aar, version: '1.2.3', maven });
		expect(artifact).toBe(join(maven, 'dev/null3d/null3d-android/1.2.3/null3d-android-1.2.3.aar'));
		expect(readFileSync(artifact, 'utf8')).toBe('aar');
		const pom = readFileSync(
			join(maven, 'dev/null3d/null3d-android/1.2.3/null3d-android-1.2.3.pom'),
			'utf8',
		);
		expect(pom).toContain('<groupId>dev.null3d</groupId>');
		expect(pom).toContain('<artifactId>null3d-android</artifactId>');
		expect(pom).toContain('<version>1.2.3</version>');
		expect(pom).toContain('<packaging>aar</packaging>');
		expect(pom).not.toContain('<dependencies>');
		expect(pom.toLowerCase()).not.toContain('okhttp');
	});

	it('takes the AAR named by the environment, and refuses one that is missing', () => {
		const root = tempRoot();
		const aar = join(root, 'library.aar');
		writeFileSync(aar, 'aar');
		const previous = process.env.NULL3D_ANDROID_AAR;
		try {
			process.env.NULL3D_ANDROID_AAR = aar;
			expect(findAndroidAar({ root: join(root, 'project'), abi: 'arm64-v8a' })).toBe(aar);
			process.env.NULL3D_ANDROID_AAR = join(root, 'missing.aar');
			expect(() => findAndroidAar({ root: join(root, 'project'), abi: 'arm64-v8a' })).toThrow(
				'does not exist',
			);
		} finally {
			if (previous === undefined) delete process.env.NULL3D_ANDROID_AAR;
			else process.env.NULL3D_ANDROID_AAR = previous;
		}
	});

	it('finds a built library in the checkout above a project', () => {
		const root = tempRoot();
		mkdirSync(join(root, 'platforms/android/lib/build/outputs/aar'), { recursive: true });
		writeFileSync(join(root, 'platforms/android/lib/build.gradle'), '');
		const aar = join(root, 'platforms/android/lib/build/outputs/aar/lib-debug.aar');
		writeFileSync(aar, 'aar');
		const previous = process.env.NULL3D_ANDROID_AAR;
		try {
			delete process.env.NULL3D_ANDROID_AAR;
			expect(findAndroidAar({ root: join(root, 'project'), abi: 'arm64-v8a' })).toBe(aar);
		} finally {
			if (previous !== undefined) process.env.NULL3D_ANDROID_AAR = previous;
		}
	});
});

describe('review fixes', () => {
	it('escapes a project name for each generated Android file', () => {
		const name = `A & B <C> 'D' "E" \\F`;
		const root = project('empty');
		const manifest = join(root, 'package.json');
		const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
		parsed.name = name;
		writeFileSync(manifest, JSON.stringify(parsed, null, 2));
		const written = addAndroid({ root });
		const settings = readFileSync(join(written.android, 'settings.gradle'), 'utf8');
		const strings = readFileSync(
			join(written.android, 'app/src/main/res/values/strings.xml'),
			'utf8',
		);
		expect(settings).toContain("rootProject.name = 'A & B <C> \\'D\\' \"E\" \\\\F'");
		expect(strings).toContain(
			`<string name="app_name">A &amp; B &lt;C&gt; \\'D\\' \\"E\\" \\\\F</string>`,
		);
	});

	it('reads the library version and application id from app/build.gradle', () => {
		expect(
			libraryVersionFromGradle(
				"dependencies { implementation('dev.null3d:null3d-android:9.8.7') }",
			),
		).toBe('9.8.7');
		expect(() => libraryVersionFromGradle('implementation "other:lib:1.0"')).toThrow(
			'dev.null3d:null3d-android',
		);
		expect(
			libraryVersionFromGradle(
				'implementation "dev.null3d:null3d-android:${project.null3dVersion}"',
			),
		).toBe('${project.null3dVersion}');
		const root = project('empty');
		const written = addAndroid({ root });
		expect(applicationIdOf(root)).toBe('dev.null3d.mygame');
		const file = join(written.app, 'build.gradle');
		writeFileSync(
			file,
			readFileSync(file, 'utf8').replace(
				"applicationId 'dev.null3d.mygame'",
				"applicationId 'com.example.edited'",
			),
		);
		expect(applicationIdOf(root)).toBe('com.example.edited');
		expect(() => {
			writeFileSync(file, '// no id');
			applicationIdOf(root);
		}).toThrow('applicationId');
	});

	it('accepts only a clean app start output', () => {
		expect(reloadProblem(0, 'Starting: Intent { cmp=dev.null3d.app/.MainActivity }')).toBeNull();
		expect(reloadProblem(1, 'Starting: Intent { cmp=dev.null3d.app/.MainActivity }')).toContain(
			'Starting: Intent',
		);
		expect(
			reloadProblem(
				0,
				'Starting: Intent { cmp=dev.null3d.app/.MainActivity }\nError: Activity not started',
			),
		).toContain('Error');
		expect(reloadProblem(0, '')).toContain('no Starting: Intent');
		expect(reloadProblem(0, 'something else')).toContain('something else');
	});

	it('pushes assets through a versioned folder and keeps the old copy on failure', () => {
		const root = tempRoot();
		function tarOf(files: Record<string, string>) {
			const source = join(root, `src-${Math.random().toString(36).slice(2)}`);
			mkdirSync(source, { recursive: true });
			for (const [name, text] of Object.entries(files)) writeFileSync(join(source, name), text);
			const made = spawnSync('tar', ['--format=ustar', '-cf', '-', '-C', source, '.'], {
				maxBuffer: 10 * 1024 * 1024,
			});
			expect(made.status).toBe(0);
			return made.stdout;
		}
		function push(input: Buffer) {
			return spawnSync('sh', ['-c', PUSH_ASSETS_SCRIPT], { cwd: root, input });
		}
		expect(push(tarOf({ 'a.txt': 'old' })).status).toBe(0);
		const files = join(root, 'files');
		expect(lstatSync(join(files, 'null3d')).isSymbolicLink()).toBe(true);
		const first = readlinkSync(join(files, 'null3d'));
		expect(readFileSync(join(files, 'null3d/a.txt'), 'utf8')).toBe('old');

		expect(push(tarOf({ 'b.txt': 'new' })).status).toBe(0);
		const second = readlinkSync(join(files, 'null3d'));
		expect(second).not.toBe(first);
		expect(existsSync(join(files, first))).toBe(false);
		expect(readFileSync(join(files, 'null3d/b.txt'), 'utf8')).toBe('new');

		const failed = push(Buffer.from('not a tar archive'));
		expect(failed.status).not.toBe(0);
		expect(readlinkSync(join(files, 'null3d'))).toBe(second);
		expect(readFileSync(join(files, 'null3d/b.txt'), 'utf8')).toBe('new');

		rmSync(join(files, 'null3d'));
		mkdirSync(join(files, 'null3d'), { recursive: true });
		writeFileSync(join(files, 'null3d/old.txt'), 'old dir');
		expect(push(tarOf({ 'c.txt': 'third' })).status).toBe(0);
		expect(lstatSync(join(files, 'null3d')).isSymbolicLink()).toBe(true);
		expect(readFileSync(join(files, 'null3d/c.txt'), 'utf8')).toBe('third');
	});

	it('finds the project sketch and reports one that is missing', () => {
		const root = project('empty');
		expect(sketchPath(root)).toBe(join(root, 'src/sketch.ts'));
		expect(() => sketchPath(root, 'src/missing.ts')).toThrow('there is no sketch');
	});

	it('warns when a release build falls back to the debug library', () => {
		const root = tempRoot();
		mkdirSync(join(root, 'platforms/android/lib/build/outputs/aar'), { recursive: true });
		writeFileSync(join(root, 'platforms/android/lib/build.gradle'), '');
		const debug = join(root, 'platforms/android/lib/build/outputs/aar/lib-debug.aar');
		writeFileSync(debug, 'aar');
		const previous = process.env.NULL3D_ANDROID_AAR;
		const warnings: string[] = [];
		const originalWarn = console.warn;
		try {
			delete process.env.NULL3D_ANDROID_AAR;
			console.warn = (...parts: unknown[]) => warnings.push(parts.join(' '));
			expect(findAndroidAar({ root: join(root, 'project'), abi: 'arm64-v8a', release: true })).toBe(
				debug,
			);
		} finally {
			console.warn = originalWarn;
			if (previous !== undefined) process.env.NULL3D_ANDROID_AAR = previous;
		}
		expect(warnings.join('\n')).toContain('lib-debug.aar');
	});
});

/** An adb program that runs `script` and records its arguments in `argumentsFile`. */
function stubAdb(dir: string, script: string) {
	const argumentsFile = join(dir, 'adb-arguments.txt');
	const path = join(dir, 'adb');
	writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${argumentsFile}"\n${script}\n`);
	chmodSync(path, 0o755);
	return { path, argumentsFile };
}

async function withAdb<T>(prog: string, run: () => Promise<T> | T): Promise<T> {
	const previous = process.env.ADB;
	process.env.ADB = prog;
	try {
		return await run();
	} finally {
		if (previous === undefined) delete process.env.ADB;
		else process.env.ADB = previous;
	}
}

describe('device commands report every failure', () => {
	it('sends the reload and accepts only a clean start output', async () => {
		const dir = tempRoot();
		const good = stubAdb(
			dir,
			'echo "Starting: Intent { cmp=dev.null3d.app/.MainActivity }"; exit 0',
		);
		await withAdb(good.path, () => {
			expect(() => reloadApp('emulator-5554', 'dev.null3d.app')).not.toThrow();
			expect(readFileSync(good.argumentsFile, 'utf8')).toContain('null3d_reload true');
		});
		const failed = stubAdb(
			tempRoot(),
			'echo "Starting: Intent { cmp=dev.null3d.app/.MainActivity }"; exit 1',
		);
		await withAdb(failed.path, () => {
			expect(() => reloadApp('emulator-5554', 'dev.null3d.app')).toThrow(
				/could not send the reload/,
			);
		});
		const errorLine = stubAdb(
			tempRoot(),
			'echo "Starting: Intent { cmp=dev.null3d.app/.MainActivity }"; echo "Error: Activity not started"; exit 0',
		);
		await withAdb(errorLine.path, () => {
			expect(() => reloadApp('emulator-5554', 'dev.null3d.app')).toThrow(/Activity not started/);
		});
		const silent = stubAdb(tempRoot(), 'exit 0');
		await withAdb(silent.path, () => {
			expect(() => reloadApp('emulator-5554', 'dev.null3d.app')).toThrow(/no Starting: Intent/);
		});
	});

	it('pushes the sketch through run-as and reports a refused push', async () => {
		const source = join(tempRoot(), 'scene');
		mkdirSync(source, { recursive: true });
		writeFileSync(join(source, 'sketch.js'), 'export default 1;\n');
		const good = stubAdb(tempRoot(), 'cat >/dev/null; exit 0');
		await withAdb(good.path, async () => {
			await pushAssets('emulator-5554', 'dev.null3d.app', source);
			const args = readFileSync(good.argumentsFile, 'utf8');
			expect(args).toContain('run-as dev.null3d.app');
		});
		const refused = stubAdb(
			tempRoot(),
			'cat >/dev/null; echo "run-as: unknown package dev.null3d.release" >&2; exit 1',
		);
		await withAdb(refused.path, async () => {
			await expect(pushAssets('emulator-5554', 'dev.null3d.release', source)).rejects.toThrow(
				/unknown package/,
			);
		});
	});

	it('stops build android on a browser-only API and names it', async () => {
		const root = project('empty');
		rmSync(join(root, 'index.html'));
		rmSync(join(root, 'src/page.ts'));
		rmSync(join(root, 'shader-permutations.txt'));
		writeFileSync(join(root, 'src/sketch.ts'), 'export default () => new OffscreenCanvas(1, 1);\n');
		const modules = join(root, 'node_modules');
		mkdirSync(join(modules, '@null3d'), { recursive: true });
		symlinkSync(join(REPO_ROOT, 'node_modules/vite'), join(modules, 'vite'), 'dir');
		for (const name of ['vite-plugin', 'engine'])
			symlinkSync(join(REPO_ROOT, 'packages', name), join(modules, '@null3d', name), 'dir');
		const nativeLibrary = join(root, 'libnull3d_native.so');
		writeFileSync(nativeLibrary, '');
		await expect(
			buildNativeSketch({
				root,
				out: join(root, 'scene'),
				nativeLibrary,
			}),
		).rejects.toThrow(/src\/sketch\.ts uses OffscreenCanvas/);
	});
});
