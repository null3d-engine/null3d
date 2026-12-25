// The GPU device probe that runs on the page thread, web side. A page measures the device in its
// probe worker, so this measures nothing.

import type { WorkerProbe } from '../../workers/probe-worker';

/** What a device probe measures on a short-lived device of the GPU that the engine picks. */
export type DeviceProbe = Pick<WorkerProbe, 'sceneColorRounding' | 'transientAttachments'>;

/** Probes the device on this thread, or answers null where the probe worker measures it. */
export async function probeDeviceOnPage(
	_powerPreference?: GPUPowerPreference,
): Promise<DeviceProbe | null> {
	return null;
}
