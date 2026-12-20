// The Creek's look, as one setting: the tone curve that maps its light to the screen, the air that
// hazes its distance, and the stage of moods that carries both, so the garden's colors are set in
// one place and a test can hold them.
import type { DirectionalLight, Environment, SketchContext } from '@null3d/engine';
import { createMoods, type Stage, type StageMap, type StageOptions } from '../../lib/stage';
import { CLOUD_TOP } from './land';

/**
 * The turn of the sun's path: in the morning its soft light comes from the opening view's upper
 * left and a little from the front, as in the concept picture.
 */
export const HEADING = Math.PI + 0.58;

/**
 * The Creek's tone curve: AgX with the punchy look's contrast, as the engine's default curve, and a
 * gentler color boost about each color's luminance. The punchy look boosts by 1.4, which pushes dark
 * yellows, such as the moss's and the bronze's, below zero blue, which the screen clips, so near
 * colors read at full strength; the Creek's boost keeps them under the clip.
 */
export const TONE_CURVE = /* wgsl */ `
#import null3d::color::{AGX_INSET, AGX_OUTSET, AGX_MIN_EV, AGX_MAX_EV, LINEAR_SRGB_TO_LINEAR_REC2020, LINEAR_REC2020_TO_LINEAR_SRGB, agx_contrast, luminance}

const POWER: f32 = 1.35;
const SATURATION: f32 = 1.0;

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
 * 1 / falloff meters, how far its color moves toward a grey, and its curve over distance. It grows
 * with the square of the distance, so the near garden stays nearly clear, about a twentieth of each
 * pixel at the opening camera's front bank, while the far cliff wall takes about three times the
 * near wall's upper face and reads lighter, as the concept's does, and the cloud sea keeps its
 * haze. Its near-neutral grey weakens far colors without the sky's blue.
 */
export const AIR = { density: 0.0068, falloff: 0.02, grey: 0.9, curve: 'exp2' } as const;

/**
 * The Creek's lit fog: the sun through the cloud above, and the mist's light over the cloud sea.
 * The garden's air is thick, so the lit part is modest and reaches across the valley.
 */
const CREEK_SHAFTS = { intensity: 4, anisotropy: 0.65, distance: 400 } as const;
/**
 * The lit fog for a low view among the trees. It covers only the garden, so its steps in depth are
 * fine enough to draw each ray between the branches.
 */
const GARDEN_SHAFTS = { intensity: 10, anisotropy: 0.75, distance: 45 } as const;

/** The Creek's stage options, the air's among them. */
export const STAGE: StageOptions = {
	heading: HEADING,
	fogDensity: AIR.density,
	fogHeight: { height: CLOUD_TOP, falloff: AIR.falloff },
	fogGrey: AIR.grey,
	fogCurve: AIR.curve,
	volumetric: CREEK_SHAFTS,
	cloudCoverage: 0.95,
	haze: { Morning: 1.4, Golden: 1.2, Dusk: 1.5 },
	// The cloud above and the cloud below both fill the garden with soft light: the sun's own light
	// is weakened and the sky's share grows, so the shadows stay soft, and the picture opens up past
	// the clear sky's exposure. The sun keeps enough to warm the faces it lights, such as the
	// statue's chest, as the concept's warm light does, with no fill to warm every face.
	exposureScale: 3.2,
	environmentScale: 1.8,
	sunScale: 0.6,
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
): Stage {
	ctx.post.set({ toneMapping: TONE_CURVE });
	const volumetric = gardenShafts ? GARDEN_SHAFTS : CREEK_SHAFTS;
	return createMoods(ctx, sun, sky, room, { ...STAGE, backgroundFog, volumetric });
}
