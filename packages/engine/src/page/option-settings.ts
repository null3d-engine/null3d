// The quality settings that the page's options and its URL switches give a start. The preset gives
// every setting that is missing here.

import type { QualitySettings } from '../quality/presets';
import { UPSCALE_PLAIN } from '../shared/upscale-word';
import type { EngineOptions } from './engine';
import type { Switches } from './switches';

/** The options of `createEngine` that are quality settings. */
type SettingOptions = Pick<EngineOptions, keyof EngineOptions & keyof QualitySettings>;

/** The quality settings among `options`. A URL switch wins over the option that it stands for. */
export function optionSettings(
	options: SettingOptions,
	switches: Partial<Switches>,
): Partial<QualitySettings> {
	// `satisfies` makes a new option that is a quality setting a type error until it is read here.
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
		geometryMemoryMiB: options.geometryMemoryMiB,
		shadowMemoryMiB: options.shadowMemoryMiB,
		maxPixels: options.maxPixels,
	} satisfies Record<keyof SettingOptions, unknown>;
}
