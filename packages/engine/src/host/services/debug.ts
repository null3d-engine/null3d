// The debug host service, web side. The DOM stats overlay, inspector and record button live in the
// debug-*.ts host modules beside this service and load on first use; this service reports no
// always-present panel.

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
