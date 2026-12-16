// The GPU device probe that runs on the page thread, native side. The native host runs no probe
// worker, so the page thread makes a short-lived device and measures what the worker measures on
// the web: how the device writes the packed small float scene color, and whether it accepts
// memoryless render targets. Without the first answer, the scene shaders on a device that
// truncates, such as an Apple GPU, would not add back the half step that the conversion takes
// away, and every frame would come out darker.

import { probeSceneColorRounding } from '../../gpu/webgpu/scene-color-rounding';
import { probeTransientAttachments } from '../../gpu/webgpu/transient';
import { webgpu } from '../../host/services/gpu';
import type { DeviceProbe } from './gpu-probe.ts';

export type { DeviceProbe } from './gpu-probe.ts';

/** Probes a short-lived device of the GPU that the engine picks, or answers null without one. */
export async function probeDeviceOnPage(
	powerPreference?: GPUPowerPreference,
): Promise<DeviceProbe | null> {
	try {
		const adapter = await webgpu()?.requestAdapter({
			featureLevel: 'compatibility',
			powerPreference,
		});
		if (!adapter) return null;
		const small = adapter.features.has('rg11b10ufloat-renderable' as GPUFeatureName);
		const device = await adapter.requestDevice(
			small ? { requiredFeatures: ['rg11b10ufloat-renderable' as GPUFeatureName] } : {},
		);
		try {
			return {
				transientAttachments: await probeTransientAttachments(device),
				sceneColorRounding: small ? await probeSceneColorRounding(device) : null,
			};
		} finally {
			device.destroy();
		}
	} catch {
		return null;
	}
}
