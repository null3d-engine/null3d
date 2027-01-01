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
