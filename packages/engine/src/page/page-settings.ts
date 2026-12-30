// The quality settings that a page gives when it starts the engine. A URL switch wins over the
// option of the same setting, and a setting that neither names is undefined, so it takes the preset's
// value.
import { UPSCALE_PLAIN } from '../shared/upscale-word';
import type { EngineOptions } from './engine';
import type { Switches } from './switches';

/** The settings that `options` and `switches` give in place of the preset's own values. */
export function pageSettingsOf(options: EngineOptions, switches: Switches) {
	return {
		maxPixelRatio: options.maxPixelRatio,
		minPixelRatio: switches.minPixelRatio ?? options.minPixelRatio,
		// The temporal upscale smooths the edges itself, from one sample for each pixel.
		antialias: !switches.upscale
			? (switches.antialias ?? options.antialias)
			: switches.upscale & UPSCALE_PLAIN
				? 'fxaa'
				: 'none',
		shadowCascades: options.shadowCascades,
		shadowMapSize: options.shadowMapSize,
		shadowTiles: options.shadowTiles,
		shadowTileSize: options.shadowTileSize,
		heroTileSize: options.heroTileSize,
		pointLightShadows: options.pointLightShadows,
		depthPrepass: switches.prepass ?? options.depthPrepass,
		momentTransparency: switches.moments ?? options.momentTransparency,
		gpuOcclusion: switches.occlusion ?? options.gpuOcclusion,
		morphTargets: options.morphTargets,
		cloudSteps: options.cloudSteps,
		softwareOcclusion: switches.occlusion ?? options.softwareOcclusion,
		textureMemoryMiB: options.textureMemoryMiB,
	};
}
