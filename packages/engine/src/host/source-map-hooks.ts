// Maps stack locations in every log call that reaches the native host hooks. The log service and
// the page bootstrap share one remapper per hooks object, so a direct hook call and a service log
// decode and cache a build's source maps once.

import { SourceMapRemapper } from './source-map.ts';
import type { NativeHostHooks } from './types.ts';

const remappers = new WeakMap<NativeHostHooks, SourceMapRemapper>();
const mappedLogHooks = new WeakSet<NativeHostHooks>();

/** The remapper that one hooks object shares across every log path. */
export function remapperFor(hooks: NativeHostHooks): SourceMapRemapper {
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

/**
 * Wraps a hooks object's log method once, mapping stack locations before the host sees them.
 * Returns false when the hooks object refuses the assignment.
 */
export function mapHookLogs(hooks: NativeHostHooks): boolean {
	if (mappedLogHooks.has(hooks)) return true;
	const original = hooks.log;
	const remapper = remapperFor(hooks);
	try {
		hooks.log = (level, message) => original.call(hooks, level, remapper.remap(String(message)));
		mappedLogHooks.add(hooks);
		return true;
	} catch {
		return false;
	}
}
