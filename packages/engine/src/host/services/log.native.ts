// The log host service, native side. Calls format their arguments as text and pass them to the
// JavaScriptCore host's log hook.

import { requireNativeHostHooks } from '../native-hooks.ts';
import type { HostLogLevel } from '../types.ts';

function formatLogArg(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
	if (typeof value === 'bigint' || typeof value === 'symbol') return value.toString();
	if (value === undefined) return 'undefined';
	if (typeof value === 'object' && value !== null) {
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	}
	return String(value);
}

export function log(level: HostLogLevel, ...args: unknown[]): void {
	requireNativeHostHooks().log(level, args.map(formatLogArg).join(' '));
}
