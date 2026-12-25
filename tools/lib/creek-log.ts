// Reads and checks the Android app's log with adb, for each tool that runs the app and takes a
// result from its log.

import { failureIn, LATE_ERROR_MS } from '../../bench/native-h2/runner/lib/app-log.mjs';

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
