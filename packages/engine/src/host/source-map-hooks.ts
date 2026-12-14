// Maps stack locations in every log call that reaches the native host hooks. The log service and
// the page bootstrap share one remapper per hooks object, so a direct hook call and a service log
// decode and cache a build's source maps once.

import { SourceMapRemapper } from './source-map.ts';
import type { NativeHostHooks } from './types.ts';

const mappedLogHooks = new WeakSet<NativeHostHooks>();

/** Wraps a hooks object's log method once, mapping stack locations before the host sees them. */
export function mapHookLogs(hooks: NativeHostHooks): void {
	if (mappedLogHooks.has(hooks)) return;
	mappedLogHooks.add(hooks);
	const original = hooks.log;
	const remapper = new SourceMapRemapper((path) => {
		try {
			return hooks.utf8Decode(hooks.readAsset(path));
		} catch {
			return undefined;
		}
	});
	try {
		hooks.log = (level, message) => original.call(hooks, level, remapper.remap(String(message)));
	} catch {
		// A host that freezes its hooks keeps the log service's own mapping wrapper.
	}
}
