// The log host service, web side. Each call reaches the matching browser console method at call
// time, so a test or tool that replaces console is seen.

import type { HostLogLevel } from '../types.ts';

export function log(level: HostLogLevel, ...args: unknown[]): void {
	const method = globalThis.console[level] ?? globalThis.console.log;
	(method as (...values: unknown[]) => void).apply(globalThis.console, args);
}
