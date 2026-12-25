// Runs adb against one connected Android device or emulator, for the native test tools.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { packedSceneHash } from './native-scene';

/** The Android SDK's adb, or adb from PATH. */
export function findAdb(): string {
	if (process.env.ADB) return process.env.ADB;
	const sdk =
		process.env.ANDROID_HOME ??
		join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
	const candidate = join(sdk, 'platform-tools/adb');
	return existsSync(candidate) ? candidate : 'adb';
}

/** The adb commands for one device, or the default device when no serial is named. */
export interface AndroidAdb {
	readonly serial: string | undefined;
	adb(argv: readonly string[], allowFailure?: boolean): string;
	shell(command: string, allowFailure?: boolean): string;
}

/** Makes an adb client for `serial`, or the default device when it is undefined. */
export function androidAdb(serial: string | undefined): AndroidAdb {
	const executable = findAdb();
	const adb = (argv: readonly string[], allowFailure = false): string => {
		const result = Bun.spawnSync([
			executable,
			...(serial === undefined ? [] : ['-s', serial]),
			...argv,
		]);
		const output = result.stdout.toString() + result.stderr.toString();
		if (result.exitCode !== 0 && !allowFailure) {
			throw new Error(`adb ${argv.join(' ')} failed:\n${output}`);
		}
		return output;
	};
	return {
		serial,
		adb,
		shell: (command, allowFailure = false) => adb(['shell', command], allowFailure),
	};
}

/** What a run records about the app file that it installs. */
export interface AndroidApp {
	readonly apkBytes: number;
	readonly apkSha256: string;
	/** The hash that names the scene in the app, or null for an app without a scene. */
	readonly scene: string | null;
}

/**
 * Reads an app file once for a run's record. A build can replace the file while the run goes on,
 * so the record's facts all come from this one read.
 */
export function readAndroidApp(path: string): AndroidApp {
	const bytes = readFileSync(path);
	return {
		apkBytes: bytes.length,
		apkSha256: createHash('sha256').update(bytes).digest('hex'),
		scene: packedSceneHash(bytes),
	};
}

/** The record that an Android emulator or device test runner writes with `--evidence`. */
export interface AndroidEvidence extends AndroidApp {
	readonly commit: string;
	readonly dirty: boolean;
	readonly apk: string;
	readonly serial: string | null;
	readonly model: string;
	readonly apiLevel: number;
	readonly pageSize: number;
	readonly result: string;
	readonly log: string;
	readonly maxDrawMs?: number;
	readonly maxDrawReason?: string;
}

/** Writes one evidence record under the repository, when an --evidence path was given. */
export function writeAndroidEvidence(
	root: string,
	option: string | undefined,
	evidence: AndroidEvidence,
): void {
	if (option === undefined) return;
	const target = isAbsolute(option) ? option : resolve(root, option);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, `${JSON.stringify(evidence, null, '\t')}\n`);
	console.log(`evidence: ${relative(root, target)}`);
}
