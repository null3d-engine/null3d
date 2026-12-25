// The log host service, web side. Each call reaches the matching browser console method at call
// time, so a test or tool that replaces console is seen.

import { emitLog } from '../log-sink.ts';
import type { HostLogLevel } from '../types.ts';

export function log(level: HostLogLevel, ...args: unknown[]): void {
	if (emitLog(level, args)) return;
	const method = globalThis.console[level] ?? globalThis.console.log;
	(method as (...values: unknown[]) => void).apply(globalThis.console, args);
}

/** Logs a warning. */
export function logWarn(...args: unknown[]): void {
	log('warn', ...args);
}

/** Logs an error. */
export function logError(...args: unknown[]): void {
	log('error', ...args);
}

/** Logs an informational message. */
export function logInfo(...args: unknown[]): void {
	log('info', ...args);
}

/** Logs a debug message. */
export function logDebug(...args: unknown[]): void {
	log('debug', ...args);
}
