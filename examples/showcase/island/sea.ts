// The sea around the island: an FFT ocean from the water add-on, three bands of long swell, wind sea
// and chop that run from the open water into the bay. The island breaks its surface, the shore fades
// against the real bed, and the add-on's shore waves slow, stand up and break on the bay's beach,
// with a wash that runs up the sand and leaves a wet line that dries. Everything the scene knows
// about the sea stays in this module, so a body of another kind can take its place by changing this
// file alone.
import type { PerspectiveCamera, QualityPreset, SketchContext } from '@null3d/engine';
import { createOcean, type OceanBand, type WaterState } from '@null3d/water';
import { PLANT_LAYER } from '../../lib/layers';
import { HARBOUR_STATE_BOX } from './harbour-state';
import { BAY, SEA_LEVEL } from './island';
import { groundHeight } from './plan';

/** How far the sea reaches past the camera, in meters: past the horizon's haze. */
export const SEA_REACH = 40000;
/** The light that the deep water scatters back, as a linear color. */
const SEA_BODY = [0.014, 0.06, 0.105] as const;
/** How far out over the water the shore's foam reaches at most, and how far back on the sand it starts, in meters. */
const FOAM_WIDTH = 9;
const FOAM_ON_SAND = 9;
/** The meters of the shore's foam that one copy of its lace covers. */
const FOAM_TILE = 11;
/**
 * How far past the camera the ocean's own surface reaches, and the segments it spends, per preset. At
 * Low the last ring of cells runs on to the horizon, so the few segments go to the water nearby.
 */
const OCEAN_DETAIL: Record<QualityPreset, { reach: number; segments: number }> = {
	low: { reach: 6000, segments: 192 },
	medium: { reach: SEA_REACH, segments: 256 },
	high: { reach: SEA_REACH, segments: 384 },
	ultra: { reach: SEA_REACH, segments: 384 },
};
/**
 * The bay's waves: a gentle swell from the open water, heading in toward the sand, with the wind sea
 * and the chop that break their crests. A band's height is its significant height, so its crests stand
 * about half of that above the level.
 */
const BAY_BANDS: readonly OceanBand[] = [
	{ tile: 180, height: 0.5, wind: 7.5, direction: 3.94, seed: 11 },
	{ tile: 64, height: 0.28, wind: 5.5, direction: 3.7, seed: 12 },
	{ tile: 24, height: 0.12, wind: 4.2, direction: 3.4, seed: 13 },
];
/**
 * The bay's shore: the box of its shore map around the cove, the breakers and the sand, and the
 * breakers that the swell makes as the water shoals from about a meter deep. The box is centered on
 * the bay with room beyond the map's border fade, so the whole active band of surf and wash keeps
 * full strength.
 */
export const SHORE = {
	origin: [BAY.x - 320, BAY.z - 320],
	size: [640, 640],
	width: 384,
	height: 384,
	period: 10,
	breakHeight: 0.7,
	breakDepth: 1.2,
	runUp: 0.8,
	dryTime: 14,
} as const;

/**
 * The layers that the sea's mirror draws: the default and the plants above the tier, and no layer
 * at a page start in the lowest quality tier, whose mirror draws the sky alone (D-590).
 */
export function seaMirrorLayers(coarser: boolean): number {
	return coarser ? 0 : 1 | PLANT_LAYER;
}

/** The surface's segments: the preset's own, or half of them at a page start in the tier (D-590). */
export function seaSegments(segments: number, coarser: boolean): number {
	return coarser ? Math.max(32, Math.round(segments / 2)) : segments;
}

/**
 * Makes the sea, and returns the call that keeps its surface, its surf and its wash up to date.
 * `coarser`, for a page that starts in the lowest quality tier, halves the surface's segments and
 * draws the sky alone into the reflection, with no scene object: the mirror redrew the whole
 * island in every frame, half the scene's triangles and draws on that tablet (D-590).
 */
export function createSea(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	withState = true,
	withShore = true,
	coarser = false,
): { update(): void; state?: WaterState } {
	const detail = OCEAN_DETAIL[ctx.quality.preset];
	const segments = seaSegments(detail.segments, coarser);
	const ocean = createOcean(ctx, {
		camera,
		level: SEA_LEVEL,
		bands: BAY_BANDS,
		reach: detail.reach,
		horizon: SEA_REACH,
		segments,
		foam: 0.3,
		// The water fades over the last couple of meters of depth, so its edge lies against the bed.
		softness: 2.5,
		reflectionScale: 0.5,
		// The mirror leaves out the surf, which lies on the water and would show only its underside.
		layers: seaMirrorLayers(coarser),
		// The route's camera always moves, and an old reflection lags behind the boats that it mirrors.
		reflectionEvery: { high: 1, ultra: 1 },
		// Keep that cadence fixed: the governor would trade it for time and the mirror would lag.
		reflectionFollowsBudget: false,
		// Clear Mediterranean water: pale sand shows through the shallows as turquoise, and the deep
		// takes the water's own blue.
		body: { color: SEA_BODY, distance: 8 },
		// The harbour's moored boats push the surface and leave foam that lingers round their hulls.
		// The preset chooses the grid's size, and its clock steps the solver with the sketch's time.
		...(withState && {
			state: {
				origin: HARBOUR_STATE_BOX.origin,
				size: HARBOUR_STATE_BOX.size,
			},
		}),
		// The bay's beach: the swell slows and breaks as the bed rises, and the wash follows it up
		// the sand. The depth is the ground's height under the sea's own level.
		...(withShore && {
			shore: {
				...SHORE,
				depthAt: (x, z) => SEA_LEVEL - groundHeight(x, z),
			},
		}),
		material: {
			color: '#ffffff',
			attenuationColor: '#38b9e4',
			attenuationDistance: 12,
		},
	});
	return {
		get state() {
			return ocean.state;
		},
		update() {
			ocean.update();
		},
	};
}
