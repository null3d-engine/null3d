// The device hints that the quality chooser reads. They are read on the page's main thread, which
// workers cannot: they have no media queries and no screen. This module holds only that read, so a
// page that asks what kind of device it runs on does not pull the capability probe in with it.

import { deviceMemory, mediaQuery, screenMinEdge } from '../host/services/device';
import type { DeviceHints } from './chooser';

/**
 * Reads the device hints on the page's main thread, which workers cannot: they have no media
 * queries and no screen.
 *
 * @category api/engine
 */
export function readDeviceHints(): DeviceHints {
	const memory = deviceMemory();
	return {
		coarsePointer: mediaQuery('(pointer: coarse)').matches,
		screenMinEdge: screenMinEdge(),
		deviceMemoryGB: memory ?? null,
	};
}
