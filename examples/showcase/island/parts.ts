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
	/** The factor of the air's haze on far objects. */
	readonly aerialPerspective: number;
	/** Whether the sky draws the physical model, rather than the analytic sky. */
	readonly physicalSky: boolean;
	/** The frames between two draws of a far shadow cascade. */
	readonly farCascadeInterval: number;
	/** The largest anisotropic filtering level. */
	readonly maxAnisotropy: number;
	/** Whether the terrain carries its wet band at the shore and the rocks' foot. */
	readonly terrainWetness: boolean;
	/** Whether the hills shade past the last shadow cascade when the terrain is made. */
	readonly farShadows: boolean;
	/**
	 * Whether the terrain is made with the coarser tier material: each layer's color alone, with
	 * no hidden repeat, no variation patches and no relief maps.
	 */
	readonly terrainCoarse: boolean;
	/** The steps of a far sun shadow's ray in the tier, or null for the preset's own. */
	readonly landShadowSteps: 0 | null;
	/** Whether the baked probe grid lights the town. */
	readonly bounce: boolean;
}

/**
 * The Island's cuts in the lowest quality tier: no haze on far things, hard sun shadows, the
 * analytic sky, far shadow cascades every eighth frame, far sun shadows off, no probe grid, and
 * Low's own anisotropic filtering. The shared stage controls and the scene's switches clear the
 * fog and lit shafts and turn the cloud shade off in the tier. The terrain's wet band and far
 * height map and the coarser ground material are made only when the terrain is created; the other
 * cuts are live and come back when the tier ends. The sea add-on pauses its own state grid in the
 * tier.
 */
export function islandTierCuts(tier: boolean): IslandTierCuts {
	return {
		angularSize: tier ? 0 : SUN_ANGULAR_SIZE,
		aerialPerspective: tier ? 0 : 1.5,
		physicalSky: !tier,
		farCascadeInterval: tier ? 8 : 2,
		maxAnisotropy: tier ? 2 : 16,
		terrainWetness: !tier,
		farShadows: !tier,
		terrainCoarse: tier,
		landShadowSteps: tier ? 0 : null,
		bounce: !tier,
	};
}

/** The live quality settings that the Island's tier writes, and the ones it gives back. */
export type IslandTierSettings = {
	readonly physicalSky: boolean;
	readonly farCascadeInterval: number;
	readonly maxAnisotropy: number;
	readonly landShadowSteps: 0 | 16 | 20 | 24 | 32;
};

/**
 * The Island's own look above the tier, which the tier replaces and gives back: its physical sky,
 * far shadow cadence, anisotropic filtering and shadow caster detail. The tier's own shadow caster
 * detail is the engine's cut, so the sketch writes none in the tier and gives these values back
 * when the tier ends.
 */
export interface IslandOwnSettings {
	readonly physicalSky: boolean;
	readonly farCascadeInterval: number;
	readonly maxAnisotropy: number;
	readonly lodShadowThreshold: number;
}

/** The Island's own look above the tier. */
export const ISLAND_OWN: Readonly<IslandOwnSettings> = {
	physicalSky: true,
	farCascadeInterval: 2,
	maxAnisotropy: 16,
	lodShadowThreshold: 2,
};

/**
 * How much of its measured error a cliff tile's coarser level counts for at a page start in the
 * lowest quality tier. A smaller error switches the level nearer, so the rock along the coast road
 * draws coarse from about four times nearer (D-590).
 */
export const TIER_CLIFF_STRAY = 1 / 4;

/**
 * Whether the loose stones on the dry stone walls' tops stand at a page start in the lowest quality
 * tier. The tier leaves them out: the walls keep their masonry, and the thousands of loose stone
 * copies and the mortar beds under them draw nothing (D-590).
 */
export const TIER_WALL_STONES = false;

/**
 * Whether the town's small props stand at a page start in the lowest quality tier: the coast and
 * rubble stones, the rocks, the harbour boats and the beach parasols with their loungers. The tier
 * leaves them out, so their models and the code-built forms they replace draw nothing (D-590).
 */
export const TIER_TOWN_PROPS = false;

/**
 * Whether the town's objects stand at a page start in the lowest quality tier: the cafes' tables
 * and chairs, the square's pots and flowers, the lamp posts and what stands beside each door. The
 * tier leaves them out, so their models and the code-built furniture they replace draw nothing
 * (D-590).
 */
export const TIER_TOWN_OBJECTS = false;

/**
 * The live settings that the Island's tier writes: the analytic sky, the far shadow cadence, the
 * anisotropic filtering and no far sun shadow steps.
 */
export function islandTierValues(cuts: IslandTierCuts): IslandTierSettings {
	return {
		physicalSky: cuts.physicalSky,
		farCascadeInterval: cuts.farCascadeInterval,
		maxAnisotropy: cuts.maxAnisotropy,
		landShadowSteps: cuts.landShadowSteps ?? 0,
	};
}

/**
 * The live settings that the Island gives back when the tier ends: its own sky, far shadow cadence,
 * anisotropic filtering and shadow caster detail, and the current preset's far sun shadow steps,
 * which the preset owns and the tier does not. A preset picked while the tier draws gives back its
 * own steps; its sky, cadence and anisotropy stay the sketch's own values above the tier.
 */
export function islandOwnValues(
	presetLandShadowSteps: IslandTierSettings['landShadowSteps'],
): IslandTierSettings & IslandOwnSettings {
	return { ...ISLAND_OWN, landShadowSteps: presetLandShadowSteps };
}

/** The current preset's own far sun shadow steps, which the Island's tier sets to none and gives back. */
export interface IslandSteps {
	/** The current preset's own steps. */
	readonly preset: 0 | 16 | 20 | 24 | 32;
	/**
	 * Notes a preset change: `settings` hold the new preset's own steps now, before the tier's
	 * cut writes none over them.
	 */
	picked(settings: { readonly landShadowSteps: 0 | 16 | 20 | 24 | 32 }): void;
}

/**
 * Keeps the current preset's own far sun shadow steps for the Island. A preset picked while the
 * tier draws writes its own steps into the settings before the change handler reads them, and the
 * tier's write of none after that never changes what is kept. The value starts as the steps of
 * the preset the page started on.
 */
export function islandSteps(presetSteps: 0 | 16 | 20 | 24 | 32): IslandSteps {
	let preset = presetSteps;
	return {
		get preset() {
			return preset;
		},
		picked(settings) {
			preset = settings.landShadowSteps;
		},
	};
}
