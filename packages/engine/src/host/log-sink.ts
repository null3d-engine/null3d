// The current log sink. A test support module sets one to capture the engine's log calls without
// replacing the platform's console, and clears it when the capture ends.

import type { HostLogLevel } from './types.ts';

/** Takes a log call's level and values instead of the platform's log. */
export type LogSink = (level: HostLogLevel, args: readonly unknown[]) => void;

let current: LogSink | undefined;

/** Sets the log sink, returning the sink that was current before it. */
export function setLogSink(next: LogSink | undefined): LogSink | undefined {
	const previous = current;
	current = next;
	return previous;
}

/** Gives a log call to the sink when one is set, and says whether it took it. */
export function emitLog(level: HostLogLevel, args: readonly unknown[]): boolean {
	if (current === undefined) return false;
	current(level, args);
	return true;
}
