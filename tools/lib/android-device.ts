// Runs adb against one connected Android device or emulator, for the native test tools.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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
