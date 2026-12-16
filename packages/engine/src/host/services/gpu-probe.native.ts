// The GPU device probe that runs on the page thread, native side. The native host runs no probe
// worker, so the page thread makes a short-lived device and measures what the worker measures on
// the web: how the device writes the packed small float scene color. Without the answer, the scene
// shaders on a device that truncates, such as an Apple GPU, would not add back the half step that
// the conversion takes away, and every frame would come out darker.

import { probeSceneColorRounding } from '../../gpu/webgpu/scene-color-rounding';
import { webgpu } from '../../host/services/gpu';

export type { SceneColorRounding } from './gpu-probe.ts';

/** Measures the scene color rounding on a short-lived device of the GPU that the engine picks. */
export async function probeSceneColorRoundingOnPage(
	powerPreference?: GPUPowerPreference,
): Promise<'toward-zero' | 'nearest' | null> {
	try {
		const adapter = await webgpu()?.requestAdapter({
			featureLevel: 'compatibility',
			powerPreference,
		});
		if (!adapter?.features.has('rg11b10ufloat-renderable' as GPUFeatureName)) return null;
		const device = await adapter.requestDevice({
			requiredFeatures: ['rg11b10ufloat-renderable' as GPUFeatureName],
		});
		try {
			return await probeSceneColorRounding(device);
		} finally {
			device.destroy();
		}
	} catch {
		return null;
	}
}
