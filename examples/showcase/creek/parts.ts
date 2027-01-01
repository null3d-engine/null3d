// The parts and effects of the creek that the address can leave out, and what the scene asks for in
// each case. A cost run measures a part by the difference, so each word takes out its own part alone.

/** The words that `?without=` takes, one for each part. */
export const PARTS = [
	'plants',
	'trees',
	'crowns',
	'shrubs',
	'grass',
	'litter',
	'leaves',
	'water',
	'state',
	'clouds',
	'broken-stones',
	'cliff',
	'rainbow',
	'relief',
	'bounce',
	'ao',
	'sky-fog',
	'exposure',
	'vignette',
] as const;

/** The lens's faint darkening toward the picture's corners. */
export const VIGNETTE = { intensity: 0.3, size: 1.1 } as const;

/** What the scene asks for, where the address leaves out the parts of `without`. */
export function partsOf(without: ReadonlySet<string> = new Set()) {
	return {
		/** Every plant of the garden, the parts below among them. */
		plants: !without.has('plants'),
		trees: !without.has('trees'),
		/** The trees' leaves. Without them, the wood stands. */
		crowns: !without.has('crowns'),
		shrubs: !without.has('shrubs'),
		grass: !without.has('grass'),
		/** The fallen leaves and needles under the trees. */
		litter: !without.has('litter'),
		/** The maples' leaves that lie on the ground and ride the creek. */
		leaves: !without.has('leaves'),
		water: !without.has('water'),
		/** The water's kept state, which carries foam and ripples from frame to frame. */
		state: !without.has('state'),
		/** The sea of cloud. Without it, the clouds' dome stays. */
		clouds: !without.has('clouds'),
		brokenStones: !without.has('broken-stones'),
		cliff: !without.has('cliff'),
		rainbow: !without.has('rainbow'),
		relief: !without.has('relief'),
		bounce: !without.has('bounce'),
		/** The ambient occlusion pass, or false for no pass. */
		ao: !without.has('ao') && { radius: 0.5 },
		/** Fog that takes its color from the sky. */
		skyFog: !without.has('sky-fog'),
		exposure: !without.has('exposure'),
		vignette: !without.has('vignette') && VIGNETTE,
	};
}

/** What the scene asks for. */
export type CreekParts = ReturnType<typeof partsOf>;

/** The sun's disc: its angular size in the sky when clear and when the cloud thickens. */
export const SUN_DISC = { clear: 0.0093, hazy: 0.02 } as const;

/** What the Creek's lowest quality tier leaves out of its look. */
export interface CreekTierCuts {
	/** The sun's angular size in radians, which softens a shadow's edge as its distance grows. */
	readonly angularSize: number;
	/** Whether the fallen leaves and needles draw as decals. */
	readonly litter: boolean;
	/** Whether the baked probe grid lights the garden. */
	readonly bounce: boolean;
	/** The factor of the air's haze on far objects. */
	readonly aerialPerspective: number;
}

/**
 * The Creek's cuts in the lowest quality tier, with `open` the share of clear sky, from 0 under
 * heavy cloud to 1 in full sun: hard sun shadow edges, no haze on far things, no litter decals and
 * no probe grid. The shared stage controls and the scene's switches clear the fog and lit shafts in
 * the tier. The engine chooses the depth prepass: on for a tablet with 4 GB that starts in the tier
 * on WebGPU, and off on WebGL2. The four presets keep the fuller look.
 */
export function creekTierCuts(tier: boolean, open = 1): CreekTierCuts {
	return {
		angularSize: tier ? 0 : SUN_DISC.hazy + (SUN_DISC.clear - SUN_DISC.hazy) * open,
		litter: !tier,
		bounce: !tier,
		aerialPerspective: tier ? 0 : 1,
	};
}

/**
 * The depth prepass that the Creek sets, from the `?prepass` switch: `true` or `false` for the
 * switch's choice, or null in the tier for the engine's own tier choice (on for a tablet with 4 GB
 * that starts in the tier on WebGPU, and off on WebGL2). Above the tier, the switch's choice or the
 * GPU path's own value.
 */
export function creekPrepass(
	prepass: string | null,
	tier: boolean,
	path: 'webgpu' | 'webgpu-compat' | 'webgl2',
): boolean | null {
	if (prepass === 'on') return true;
	if (prepass === 'off') return false;
	return tier ? null : path === 'webgl2';
}
