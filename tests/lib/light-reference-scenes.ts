// The places in Creek and Island where the light reference compares the engine's light with the
// traced light, and what a ray needs to know of each scene. `tools/light-reference.ts` runs them.

/**
 * The scenes' layers of plants, of what fills the air and of things with an inside, as `examples/lib/layers.ts` names them.
 * A unit test holds them equal, since that module's types need the browser's.
 */
export const SCENE_LAYERS = {
	PLANT_LAYER: 1 << 28,
	EFFECT_LAYER: 1 << 29,
	INTERIOR_LAYER: 1 << 30,
} as const;
const { PLANT_LAYER, EFFECT_LAYER, INTERIOR_LAYER } = SCENE_LAYERS;

type Place = readonly [number, number, number];

/** A view of the scene, with the white cards that stand in it. */
export interface LightSpot {
	/** The camera's place and the point that it looks at, in the world. */
	eye: Place;
	target: Place;
	/** The vertical field of view, in degrees. */
	fov: number;
	/**
	 * The cards, by name. Each stands where a ray from the eye meets the first solid surface, flat
	 * against it. The ray's direction counts right, up and forward from the camera.
	 */
	cards: Readonly<Record<string, Place>>;
}

/** What the reference knows of a scene. */
export interface LightScenePlan {
	/** The sketch module, from the repository's root. */
	sketch: string;
	/** Switches for the sketch's address, besides the camera's place and the hour. */
	switches: Readonly<Record<string, string>>;
	/** The layers whose surfaces stop light, and the layers of leaf cards, which stop a share. */
	solid: number;
	leaves: number;
	/** The layers of what fills the air, such as mist, which no picture shows and no ray meets. */
	air: number;
	/** How far a ray goes before it counts as gone from the scene, in meters. */
	reach: number;
	/** How near a lamp a surface counts as its own body, in meters. */
	lampBody: number;
	/** True where a black surface that glows is a lamp's flame, whose light the lamp gives. */
	flames: boolean;
	/** The side of a card, in meters. */
	card: number;
	spots: Readonly<Record<string, LightSpot>>;
}

/** Every layer of solid things below the markers of plants, effects and interiors, and interiors. */
const ISLAND_SOLID = (PLANT_LAYER - 1) | INTERIOR_LAYER;

export const LIGHT_SCENES: Readonly<Record<string, LightScenePlan>> = {
	island: {
		sketch: '/examples/showcase/island/sketch.ts',
		switches: { grown: '1', fog: 'off', shafts: 'off', 'cloud-shade': 'off', walkers: '1' },
		solid: ISLAND_SOLID,
		leaves: PLANT_LAYER,
		air: EFFECT_LAYER,
		reach: 400,
		lampBody: 0.5,
		flames: true,
		card: 0.4,
		spots: {
			lane: {
				eye: [-123.2, 9.1, 184.9],
				target: [-123.2, 9, 174.9],
				fov: 70,
				cards: { ground: [0, -0.5, 1], 'west wall': [-0.9, 0.1, 1], house: [0.75, -0.1, 1] },
			},
			'side street': {
				eye: [-21.8, 8.4, 203.9],
				target: [-12.5, 8.3, 207.6],
				fov: 70,
				cards: { ground: [0, -0.5, 1], north: [-0.78, 0.1, 1], south: [0.55, 0.01, 1] },
			},
			quay: {
				eye: [-88.6, 4.2, 274.9],
				target: [-78.6, 4.2, 275.5],
				fov: 70,
				cards: { ground: [0, -0.5, 1], 'near wall': [-0.9, 0.1, 1], 'far wall': [-0.55, 0.05, 1] },
			},
			church: {
				eye: [-97, 7.8, 207],
				target: [-92, 8.4, 198],
				fov: 70,
				cards: { ground: [0, -0.5, 1], front: [0, 0.1, 1], side: [-0.45, 0.1, 1] },
			},
		},
	},
	creek: {
		sketch: '/examples/showcase/creek/sketch.ts',
		switches: { grown: '1' },
		solid: 1,
		leaves: PLANT_LAYER,
		air: EFFECT_LAYER,
		reach: 200,
		lampBody: 0.5,
		flames: true,
		card: 0.3,
		spots: {
			bank: {
				eye: [-8, 2.2, 8],
				target: [-8, 1.6, 4],
				fov: 70,
				cards: { ground: [0.3, -0.5, 1], rock: [-0.3, -0.1, 1] },
			},
			gate: {
				eye: [10.6, 3.4, 7],
				target: [11.2, 3.4, 2.5],
				fov: 70,
				cards: { ground: [0, -0.5, 1], 'left post': [-0.3, 0, 1], 'right post': [0.3, 0, 1] },
			},
			ridge: {
				eye: [-2, 3.4, -18],
				target: [2, 4, -18],
				fov: 70,
				cards: { ground: [0.15, -0.5, 1], rock: [0.15, -0.1, 1] },
			},
			lantern: {
				eye: [11.9, 2.2, 25.2],
				target: [11.9, 1.6, 20.8],
				fov: 70,
				cards: { ground: [0, -0.5, 1], stone: [0, -0.05, 1] },
			},
		},
	},
};

/** How one run of the light reference page measures a spot. */
export interface LightRun {
	paths: number;
	/** The engine's pixels along one side of a pixel of the traced picture, and that pixel's paths. */
	picture?: { scale: number; paths: number };
	seed?: number;
	/** The canvas in pixels. */
	size?: string;
	/** Further switches for the sketch, such as the scene's mood, and for the page and the engine. */
	sketch?: Readonly<Record<string, string>>;
	page?: Readonly<Record<string, string>>;
}

/** The address of the page that measures a spot, from the test pages' folder. */
export function lightPage(plan: LightScenePlan, spot: LightSpot, run: LightRun): string {
	const shot = [...spot.eye, ...spot.target, 10].join(',');
	const sketch = new URLSearchParams({
		// The scene's own camera stands at the spot from its start, twice, since a route needs two shots.
		// The lamps that a scene lights near the eye and its levels of detail then fit the spot.
		route: `${shot};${shot}`,
		...plan.switches,
		...run.sketch,
	});
	const page = new URLSearchParams({
		demo: `${plan.sketch}?${sketch}`,
		size: run.size ?? '480x360',
		...run.page,
		request: JSON.stringify({
			// The page needs no other spot, and an address has a limit.
			plan: { ...plan, spots: {} },
			spot,
			paths: run.paths,
			...(run.picture && { picture: run.picture }),
			seed: run.seed ?? 1,
		}),
	});
	return `light-reference.html?${page}`;
}
