// The log host service, native side. Calls format their arguments as text, map stack locations
// through the build's source maps and pass them to the JavaScriptCore host's log hook.

import { errorText } from '../error-text.ts';
import { emitLog } from '../log-sink.ts';
import { requireNativeHostHooks } from '../native-hooks.ts';
import { mapHookLogs, remapperFor } from '../source-map-hooks.ts';
import type { HostLogLevel } from '../types.ts';

/** Names a typed array by its kind and length, as its elements would make a text of many megabytes. */
function shortenView(_key: string, value: unknown): unknown {
	if (!ArrayBuffer.isView(value)) return value;
	const { length = value.byteLength } = value as { length?: number };
	return `${Object.prototype.toString.call(value).slice(8, -1)}(${length})`;
}

function formatLogArg(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Error) return errorText(value);
	if (typeof value === 'bigint' || typeof value === 'symbol') return value.toString();
	if (value === undefined) return 'undefined';
	if (ArrayBuffer.isView(value)) return String(shortenView('', value));
	if (typeof value === 'object' && value !== null) {
		try {
			return JSON.stringify(value, shortenView);
		} catch {
			// The text of a list is the text of each element.
			return Array.isArray(value) ? `Array(${value.length})` : String(value);
		}
	}
	return String(value);
}

export function log(level: HostLogLevel, ...args: unknown[]): void {
	if (emitLog(level, args)) return;
	const hooks = requireNativeHostHooks();
	const message = args.map(formatLogArg).join(' ');
	if (mapHookLogs(hooks)) hooks.log(level, message);
	else hooks.log(level, remapperFor(hooks).remap(message));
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
