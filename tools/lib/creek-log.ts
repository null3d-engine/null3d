// Finds the failures that the live Creek app writes in a device log, for each tool that runs the
// app and reads its log. The rules are those of the release phones.

import { lateFailure } from '../../bench/native-h2/phones/rules.mjs';

/**
 * What a tool that reads the log with adb asks for: the lines of the app's Java code and of its
 * scripts, and what the system writes when the app's Java or native code crashes.
 */
export const CREEK_LOG_TAGS = ['Null3DCreek:V', 'null3d:V', 'AndroidRuntime:E', 'libc:F'] as const;

/** What the app logs when the wrong GPU call of a control run gives no GPU error. */
const CONTROL_FAIL = 'NULL3D_CREEK_CONTROL_FAIL';

/**
 * The first line of a log that names a crash of the app, a GPU error or another failure of the Creek
 * app, or undefined when the log is clean. Another app's crash is no failure. The app keeps drawing
 * after an error in the sketch or on the GPU, and goes on to log the result that a tool waits for,
 * so a tool must ask this before it accepts a result. `wrongCall` says that the run makes one wrong
 * GPU call on purpose, which the GPU must reject.
 */
export function creekFailure(
	log: string,
	{ wrongCall = false }: { wrongCall?: boolean } = {},
): string | undefined {
	return (
		lateFailure(wrongCall ? 'picture' : 'scene', log) ??
		log
			.split('\n')
			.find((line) => line.includes(CONTROL_FAIL))
			?.trim()
	);
}
