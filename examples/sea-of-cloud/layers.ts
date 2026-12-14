// The sea-of-cloud demo's scene: two cloud layers at their real heights above the ground, the sun's
// path, the camera's place and look, and the steps and budget that each preset takes. The sketch
// builds the sky and runs the clock on them (./sketch.ts).
import type { CloudLayer, GradingSettings, Quality, TimeOfDayOptions } from '@null3d/engine';

/**
 * The sun's path turned about +Y, so that it sets about thirty degrees right of the view's middle
 * and stays out of the frame, as the reference's sun does.
 */
export const DAY: TimeOfDayOptions = { heading: -0.55, model: 'physical' };
/** Where the camera stands, in the scene's units. The sky's altitude lifts it over the sea. */
export const EYE = [0, 0, 0] as const;
/**
 * A point a metre ahead and a little above the horizon, so a drag turns the view in place, the
 * cumulus fills the frame and the sea sits along its base.
 */
export const TARGET = [-0.98, -0.04, 0] as const;
/**
 * The clouds' march steps on each preset, of the engine's highest, which Ultra takes. The sky is
 * the whole scene, and the engines of weaker devices scale the count down.
 */
export const CLOUD_STEPS = { low: 24, medium: 32, high: 32, ultra: 64 } as const;
/**
 * The layered clouds' GPU time in each frame on a desktop at High, in ms, which the clouds' budget
 * reports. The engine does not measure the clouds; it scales this figure into the budget that the
 * governor spends. The march takes three times the samples it took before the dither's removal,
 * so the figure leaves it room to keep the tested density on a desktop and still scales a weaker
 * device's steps down.
 */
export const CLOUD_MS = 18;
/** The lowest share of a preset's steps that the frame-budget governor cuts the clouds to. */
export const CLOUD_FLOOR = 0.75;
/**
 * The stops that the exposure opens by at dusk, as a timelapse camera's does, so the blue hour shows
 * its colours. The sky past sunset is about a hundred times darker than at sunset, more than the
 * hour's own exposure makes up for.
 */
export const DUSK_STOPS = 3.5;
/**
 * The stops that the exposure opens by once night has fallen. The physical sky's own night exposure
 * already opens for the moon and keeps the sky dark, so more stops wash the night out; the moon's
 * light alone shows the cloud tops. A brighter night stays one number away.
 */
export const NIGHT_STOPS = 1;
/** Seconds between two posts of the panel while its hour moves by itself. */
export const PANEL_EVERY = 0.5;
/**
 * How much higher the view stands at night, in meters. The day looks up at the cloud's dark
 * underside from below its base; the moonlit tops are only in view from above them, so the view
 * rises as night falls.
 */
export const NIGHT_LIFT = 4000;
/**
 * What the demo multiplies the physical moon's light by. The model's moon leaves the tops too dark
 * to read at the exposure that keeps the sky dark; this lifts the tops into view while the sky
 * stays near black.
 */
export const NIGHT_MOON = 2;

/** The sea's depth above its base, in meters: the camera stands at its top. */
const SEA_DEPTH = 500;
/** The cumulus body's depth above its base, in meters. */
const TOWER_DEPTH = 400;

/** A layer with the depth, cover and size that the scene sets. */
export type SizedLayer = CloudLayer & { thickness: number; coverage: number; size: number };

/**
 * The scene's two layers: a sea of stratocumulus and the cumulus towers that rise from it. The panel
 * sets the cover and the sizes of both.
 */
export const sea = {
	kind: 'stratocumulus',
	base: 1500,
	thickness: SEA_DEPTH,
	coverage: 0.2,
	size: 1800,
} satisfies CloudLayer as SizedLayer;
export const towers = {
	kind: 'cumulus',
	base: 2500,
	thickness: TOWER_DEPTH,
	coverage: 0.45,
	towers: 0.7,
	top: 7500,
	lifetime: 1800,
	size: 2400,
} satisfies CloudLayer as SizedLayer;
/** The two layers in the engine's order: the sea and its towers. */
export const LAYERS = [sea, towers];

/** The day's grade: the reference's soft, low-saturation pastels, with a warm high side. */
export const DAY_GRADE: GradingSettings = {
	lift: [0.33, 0.33, 0.36],
	gamma: [1.24, 1.24, 1.23],
	gain: [1, 1, 1],
	saturation: 0.62,
	splitToning: { shadows: '#8a90b0', highlights: '#ffd8a8', balance: 0.1, strength: 0.35 },
};
/**
 * The night's grade: a low floor and a cooler split tone keep the sky dark and the moonlight cool,
 * and the gain lifts the moonlit tops clear of it.
 */
export const NIGHT_GRADE: GradingSettings = {
	lift: [0.02, 0.02, 0.035],
	gamma: [1.06, 1.06, 1.06],
	gain: [1.1, 1.1, 1.14],
	saturation: 0.6,
	splitToning: { shadows: '#6a7488', highlights: '#c8d8ff', balance: 0.1, strength: 0.3 },
};

/**
 * Sets the cloud steps that each preset draws and the clouds' frame budget, and keeps them in step
 * with the governor's scale. Low and Medium draw the flat layers, and WebGL2 stops at Medium, so the
 * demo asks for the physical sky's march on every preset: a phone at Low would otherwise draw the
 * analytic sky's smooth slab instead of a sea of cloud. The budget lets the governor cut the steps
 * before it lowers the render scale.
 */
export function applyCloudBudget(quality: Quality): void {
	let share = 1;
	const fit = () => {
		const cloudSteps = Math.round(CLOUD_STEPS[quality.preset] * share);
		if (quality.settings.cloudSteps !== cloudSteps || !quality.settings.physicalSky)
			quality.set({ cloudSteps, physicalSky: true });
	};
	quality.setBudget({
		name: 'clouds',
		ms: CLOUD_MS,
		min: CLOUD_FLOOR,
		onScale: (scale) => {
			share = scale;
			fit();
		},
	});
	quality.onChange(fit);
	// The first frame needs the settings at once: an `onChange` comes only from a later change of
	// preset, and a page at Low would draw its planes until then.
	fit();
}
