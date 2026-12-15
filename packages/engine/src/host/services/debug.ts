// The debug host service, web side. The DOM stats overlay, inspector and page meters move behind
// this service in the debug migration stage; until their callers use it, it reports no panel.

import type { HostDebug } from '../types.ts';

/** Makes the web debug service. */
export function createWebDebugService(): HostDebug {
	return {
		stats: () => undefined,
		inspector: () => undefined,
		recordButton: () => undefined,
		pageMeters: () => undefined,
	};
}
