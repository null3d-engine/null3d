// The Creek's look, as one setting: the tone curve that maps its light to the screen, the air that
// hazes its distance, and the stage of moods that carries both, so the garden's colors are set in
// one place and a test can hold them.
import type { DirectionalLight, Environment, SketchContext } from '@null3d/engine';
import { createMoods, type Stage, type StageMap, type StageOptions } from '../../lib/stage';
import { loadStars } from '../../lib/stars';
import { CLOUD_TOP } from './land';

/**
 * The turn of the sun's path: in the morning its light comes from the opening view's left, a
 * little toward the camera, so every tree, crag and roof shows a warm side and a cool side, and the
 * low run along the creek looks toward it.
 */
export const HEADING = Math.PI + 0.12;

/**
 * The Creek's tone curve: AgX with the punchy look's contrast, as the engine's default curve, and a
 * gentler color boost about each color's luminance. The punchy look's own boost pushes dark yellows,
 * such as the moss's and the bronze's, below zero blue, which the screen clips; the Creek's boost
 * keeps them under the clip.
 */
export const TONE_CURVE = /* wgsl */ `
#import null3d::color::{AGX_INSET, AGX_OUTSET, AGX_MIN_EV, AGX_MAX_EV, LINEAR_SRGB_TO_LINEAR_REC2020, LINEAR_REC2020_TO_LINEAR_SRGB, agx_contrast, luminance}

const POWER: f32 = 1.35;
const SATURATION: f32 = 1.2;

fn toneCurve(color: vec3f) -> vec3f {
    let inset = AGX_INSET * (LINEAR_SRGB_TO_LINEAR_REC2020 * color);
    let logged = (log2(max(inset, vec3f(1e-10))) - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV);
    let looked = pow(max(agx_contrast(saturate(logged)), vec3f(0.0)), vec3f(POWER));
    let luma = luminance(looked);
    let curved = AGX_OUTSET * (luma + SATURATION * (looked - luma));
    let rec2020 = pow(max(curved, vec3f(0.0)), vec3f(2.2));
    return saturate(LINEAR_REC2020_TO_LINEAR_SRGB * rec2020);
}
`;

/**
 * The air: its density at the cloud's tops, how fast it thins above them, by a factor of e every
 * 1 / falloff meters, and its curve over distance. It grows
 * with the square of the distance, so the near garden stays clear, while the far cliff wall takes
 * more than the near one and reads lighter, and the cloud sea hazes toward the horizon. It takes the
 * sky's color in each direction, so far things turn blue behind the warm garden.
 */
export const AIR = { density: 0.0045, falloff: 0.02, curve: 'exp2' } as const;

/**
 * The Creek's lit fog: the sun's rays through the haze, across the whole garden. It stays modest,
 * since a view toward the sun looks through all of it, and more would wash the garden's colors out.
 */
const CREEK_SHAFTS = { intensity: 0.32, anisotropy: 0.6, distance: 160 } as const;
/**
 * The lit fog for a low view among the trees. It covers only the garden, so its steps in depth are
 * fine enough to draw each ray between the branches.
 */
const GARDEN_SHAFTS = { intensity: 10, anisotropy: 0.75, distance: 45 } as const;

/** The light shafts of a view: the valley's, or a low view's among the trees. */
export const shaftsOf = (garden: boolean) => (garden ? GARDEN_SHAFTS : CREEK_SHAFTS);

/** The Creek's stage options, the air's among them. */
export const STAGE: StageOptions = {
	heading: HEADING,
	fogDensity: AIR.density,
	fogHeight: { height: CLOUD_TOP, falloff: AIR.falloff },
	skyFog: true,
	fogCurve: AIR.curve,
	volumetric: CREEK_SHAFTS,
	cloudCoverage: 0.3,
	haze: { Morning: 1, Midday: 0.15, Afternoon: 0.2, Golden: 1.2, Dusk: 1.3 },
	// The sun leads the picture and the sky fills its shade: the main light takes the larger factor,
	// so each form has a warm side and a cool side, and the exposure opens up until the shade under
	// the trees reads.
	exposureScale: 3.3,
	// The low sun and the sky after sunset give little light, so the lens opens for them.
	exposureAt: {
		Dawn: 1.35,
		Morning: 0.86,
		Midday: 0.55,
		Afternoon: 0.65,
		Golden: 1.45,
		Dusk: 1.45,
		Night: 1.33,
	},
	environmentScale: 1.3,
	// A thick sea of clouds gives back most of the sun, so it lights the cliff and the shade from below.
	groundAlbedo: 0.5,
	sunAt: { Morning: 1.45, Night: 1.1 },
	environmentAt: { Morning: 0.86, Midday: 1.35, Afternoon: 1.2, Night: 0.75 },
	// By night the eye loses color and sees blue best, so the moonlit garden turns cool and pale.
	nightEye: 0.8,
	sunScale: 2.4,
	backdrop: [0.02, 0.03, 0.05],
};

/**
 * Sets the Creek's tone curve and makes its stage of moods, with its air. The garden opens on a
 * soft morning under heavy cloud, with the air thick over the cloud sea.
 */
export function createCreekStage(
	ctx: SketchContext,
	sun: DirectionalLight,
	sky: Environment | Promise<Environment>,
	room: StageMap,
	/** How much of the fog the sky and the background take, from 0 to 1. */
	backgroundFog = 0,
	/** True draws the light's rays for a low view among the trees, not across the valley. */
	gardenShafts = false,
	/** The time that a measurement holds the sky's clouds at. */
	cloudClock?: number,
	/** False gives the fog the hour's one color of the air, for a cost run. */
	skyFog = true,
): Stage {
	ctx.post.set({ toneMapping: TONE_CURVE });
	const volumetric = shaftsOf(gardenShafts);
	return createMoods(ctx, sun, sky, room, {
		...STAGE,
		backgroundFog,
		skyFog,
		volumetric,
		...(cloudClock !== undefined && { cloudClock }),
		// The sky of an autumn night at the creek's latitude.
		starMap: () => loadStars(ctx.assets),
		starLatitude: 35,
		sunRightAscension: 240,
		starScale: 3,
	});
}
