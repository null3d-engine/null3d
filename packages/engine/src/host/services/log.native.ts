// The log host service, native side. Calls format their arguments as text, map stack locations
// through the build's source maps and pass them to the JavaScriptCore host's log hook.

import { requireNativeHostHooks } from '../native-hooks.ts';
import { SourceMapRemapper } from '../source-map.ts';
import type { HostLogLevel, NativeHostHooks } from '../types.ts';

const remappers = new WeakMap<NativeHostHooks, SourceMapRemapper>();

function remapperFor(hooks: NativeHostHooks): SourceMapRemapper {
	let remapper = remappers.get(hooks);
	if (remapper === undefined) {
		remapper = new SourceMapRemapper((path) => {
			try {
				return hooks.utf8Decode(hooks.readAsset(path));
			} catch {
				return undefined;
			}
		});
		remappers.set(hooks, remapper);
	}
	return remapper;
}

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
	const hooks = requireNativeHostHooks();
	const message = args.map(formatLogArg).join(' ');
	hooks.log(level, remapperFor(hooks).remap(message));
}
