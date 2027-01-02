// High's showcase values: the scenes that carry the 60 fps floor at High give themselves cheaper
// sky cloud steps and a smaller share for ambient occlusion and the effects that share its grid,
// while Ultra and the shared presets keep their own values.
import type { Quality, QualityPreset, QualitySettings } from '@null3d/engine';

/** The cloud march steps that High's showcase scenes draw. */
export const HIGH_CLOUD_STEPS = 24;
/** The share of the render size each way that High's showcase scenes give the shared screen grid. */
export const HIGH_AO_SCALE = 0.25;

/** The settings that a showcase sets for High alone, or undefined for every other preset. */
export function highShowcaseSettings(
	preset: QualityPreset,
): Pick<QualitySettings, 'cloudSteps' | 'aoScale'> | undefined {
	return preset === 'high' ? { cloudSteps: HIGH_CLOUD_STEPS, aoScale: HIGH_AO_SCALE } : undefined;
}

/**
 * Returns a quality change handler that gives High its showcase values when the page changes to
 * High. A change of any other setting keeps the value that was chosen while the preset stayed.
 */
export function keepHighShowcaseSettings(quality: Quality): () => void {
	let applied = quality.preset;
	return () => {
		if (quality.preset === applied) return;
		applied = quality.preset;
		const values = highShowcaseSettings(quality.preset);
		if (values) void quality.set(values);
	};
}
