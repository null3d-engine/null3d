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

/** The sun's angular size in radians, which softens its shadows above the lowest quality tier. */
export const SUN_ANGULAR_SIZE = 0.0093;

/** What the Island's lowest quality tier leaves out or lightens. */
export interface IslandTierCuts {
	/** The sun's angular size in radians. The tier draws hard shadow edges. */
	readonly angularSize: number;
	/** Whether the scene's fog draws. */
	readonly fog: boolean;
	/** Whether the lit shafts draw. */
	readonly shafts: boolean;
	/** The factor of the air's haze on far objects. */
	readonly aerialPerspective: number;
	/** Whether the sky draws the physical model, rather than the analytic sky. */
	readonly physicalSky: boolean;
	/** The frames between two draws of a far shadow cascade. */
	readonly farCascadeInterval: number;
	/** The largest anisotropic filtering level. */
	readonly maxAnisotropy: number;
	/** Whether the sky's clouds shade the scene. */
	readonly cloudShade: boolean;
	/** Whether the terrain carries its wet band at the shore and the rocks' foot. */
	readonly terrainWetness: boolean;
	/** Whether the hills shade past the last shadow cascade. */
	readonly farShadows: boolean;
	/** Whether the harbour's state grid runs. */
	readonly harbourState: boolean;
	/** Whether the baked probe grid lights the town. */
	readonly bounce: boolean;
}

/**
 * The Island's cuts in the lowest quality tier: clear air with no lit shafts and no haze on far
 * things, hard sun shadows, the analytic sky, cloud shade off, far shadow cascades every eighth
 * frame, the terrain's wet band off, no hills' far shadows, no harbour state grid and no probe
 * grid, and Low's own anisotropic filtering. The four presets keep the fuller look.
 */
export function islandTierCuts(tier: boolean): IslandTierCuts {
	return {
		angularSize: tier ? 0 : SUN_ANGULAR_SIZE,
		fog: !tier,
		shafts: !tier,
		aerialPerspective: tier ? 0 : 1.5,
		physicalSky: !tier,
		farCascadeInterval: tier ? 8 : 2,
		maxAnisotropy: tier ? 2 : 16,
		cloudShade: !tier,
		terrainWetness: !tier,
		farShadows: !tier,
		harbourState: !tier,
		bounce: !tier,
	};
}
