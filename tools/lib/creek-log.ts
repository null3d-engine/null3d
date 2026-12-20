// Reads and checks the Android app's log with adb, for each tool that runs the app and takes a
// result from its log.

import { failureIn } from '../../bench/native-h2/runner/lib/app-log.mjs';

/**
 * What a tool asks adb for besides the tags of its own screen: the lines of the page's scripts and
 * the engine, and what the system writes when the app's Java or native code crashes.
 */
const SHARED_TAGS = ['null3d:V', 'AndroidRuntime:E', 'libc:F'];

/** The adb command that gives the log of a screen of the app, whose Java code logs with `tags`. */
export const appLogcat = (...tags: string[]): string[] => [
	'logcat',
	'-d',
	'-s',
	...tags.map((tag) => `${tag}:V`),
	...SHARED_TAGS,
];

/**
 * The wait between the app's result and the last look at its log, in milliseconds. The GPU reports
 * an error only after it has worked on the frame, and a few frames can wait for it. The app draws
 * on after its result, so this time holds many frames, also on a slow phone or an emulator.
 */
const LATE_ERROR_MS = 3000;

/** The log that `read` gives once an error of the frames before the result has had time to come. */
export async function lateLog(read: () => string): Promise<string> {
	await Bun.sleep(LATE_ERROR_MS);
	return read();
}

/** Ends the run of `what` when the log names a failure of the app, and shows the log. */
export function refuseFailure(what: string, log: string): void {
	const failure = failureIn(log);
	if (failure === undefined) return;
	console.error(log);
	throw new Error(`${what} failed: ${failure}`);
}
