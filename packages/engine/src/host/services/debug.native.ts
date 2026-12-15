// The debug host service, native side. There is no native debug overlay; every entry point is a
// no-op that returns undefined.

import type { HostDebug } from '../types.ts';

/** Makes the native debug service, a no-op on native. */
export function createNativeDebugService(): HostDebug {
	return {
		stats: () => undefined,
		inspector: () => undefined,
		recordButton: () => undefined,
		pageMeters: () => undefined,
	};
}
