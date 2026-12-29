// The effects of the island that the address can leave out, and what the scene asks for in each case.
// A cost run measures an effect by the difference, so each word takes out its own effect alone.
import type { QualityPreset } from '@null3d/engine';

/** The words that `?without=` takes, one for each effect. */
export const PARTS = [
	'ao',
	'sky-fog',
	'far-shadows',
	'shore',
	'hex-tiling',
	'masks',
	'lamp-shadows',
] as const;

/**
 * The lamps nearest the camera that also cast a shadow down their street, on each preset. Low draws
 * none, as each one draws a shadow map of its own. Its lamps keep all of their light as point lights.
 */
const SHADOWED_LAMPS: Record<QualityPreset, number> = { low: 0, medium: 2, high: 2, ultra: 2 };
const NO_LAMPS: typeof SHADOWED_LAMPS = { low: 0, medium: 0, high: 0, ultra: 0 };

/** What the scene asks for, where the address leaves out the parts of `without`. */
export function partsOf(without: ReadonlySet<string> = new Set()) {
	return {
		/** The ambient occlusion pass, or false for no pass. */
		ao: !without.has('ao') && { radius: 0.7 },
		/** Fog that takes its color from the sky. */
		skyFog: !without.has('sky-fog'),
		/** The hills' shadows past the last shadow cascade. */
		farShadows: !without.has('far-shadows'),
		/** The waves that run up the beach. */
		shore: !without.has('shore'),
		/** The hidden repeats of the plaster, the stone and the paving. */
		hexTiling: !without.has('hex-tiling'),
		/** The moss, dirt and wear on the boats' teak. Without them, its tint and roughness stay. */
		masks: !without.has('masks'),
		/** The lamps that cast shadows, on each preset. Without them, the point lights take their light. */
		shadowedLamps: without.has('lamp-shadows') ? NO_LAMPS : SHADOWED_LAMPS,
	};
}

/** What the scene asks for. */
export type IslandParts = ReturnType<typeof partsOf>;
