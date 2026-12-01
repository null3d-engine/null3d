// The light level of the scene, below the quality presets: on a weak device the stops draw fewer
// cars, buildings and lamps, and the park leaves out its heaviest exhibits. A device gets it when
// its GPU path is WebGPU's compatibility mode, when it draws with WebGL2 at Low, or when the
// governor has entered its lowest tier.
import type { QualityPreset, Tier } from '@null3d/engine';

export function isLite(tier: Tier, preset: QualityPreset, lowest: boolean): boolean {
	return lowest || tier === 'webgpu-compat' || (tier === 'webgl2' && preset === 'low');
}
