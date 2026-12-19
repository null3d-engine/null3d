// Finds the failures that the live Creek app writes in a device log, for each tool that runs the
// app and reads its log.

/** What every Creek run must keep out of its log. */
const CREEK_FAILURES = [
	'NULL3D_CREEK_FAIL',
	'NULL3D_CREEK_BOOT_FAIL',
	'NULL3D_CREEK_SKETCH_ERROR',
	'FATAL EXCEPTION',
];

/**
 * The first line of a log that names a failure of the Creek app, or undefined when the log is
 * clean. The app keeps drawing after an error in the sketch, and goes on to log the result that a
 * tool waits for, so a tool must ask this before it accepts a result. `own` adds the failures that
 * one kind of run logs.
 */
export function creekFailure(log: string, own: readonly string[] = []): string | undefined {
	const marks = [...CREEK_FAILURES, ...own];
	return log
		.split('\n')
		.find((line) => marks.some((mark) => line.includes(mark)))
		?.trim();
}
