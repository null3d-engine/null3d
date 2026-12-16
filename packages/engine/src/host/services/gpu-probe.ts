// The GPU device probe that runs on the page thread, web side. A page measures the device in its
// probe worker, so this measures nothing.

/** How a device writes the packed small float scene color, or null where nothing measured it. */
export type SceneColorRounding = 'toward-zero' | 'nearest' | null;

/** Measures the scene color rounding on this thread; the web measures it in the probe worker. */
export async function probeSceneColorRoundingOnPage(
	_powerPreference?: GPUPowerPreference,
): Promise<SceneColorRounding> {
	return null;
}
