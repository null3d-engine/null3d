// The inspector panel loader, native side. The native host has no DOM panel.

import type { Inspector, InspectorBridge } from './debug-inspector';

/** Refuses to load the inspector panel; the native host has none. */
export function loadInspector(_bridge: InspectorBridge): Promise<Inspector> {
	return Promise.reject(new Error('null3D: the inspector is not available on the native host.'));
}
