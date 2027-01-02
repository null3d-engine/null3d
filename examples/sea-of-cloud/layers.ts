// The sea-of-cloud demo's scene: two cloud layers at their real heights above the ground, the sun's
// path, the camera's place and look, and the steps and budget that each preset takes. The sketch
// builds the sky and runs the clock on them (./sketch.ts).
import {
	type CloudLayer,
	type GradingSettings,
	math,
	type Quality,
	type TimeOfDayOptions,
} from '@null3d/engine';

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
 * the whole scene; a slower device takes a lighter preset, which draws fewer steps.
 */
export const CLOUD_STEPS = { low: 48, medium: 48, high: 64, ultra: 64 } as const;
/**
 * The most pixels of the scene that each preset draws, whatever the size of the canvas. The clouds
 * fill the view and march every pixel while they move: the camera stands among the clouds, beside
 * the towers over the sea, which the history follows at one height alone. The render scale
 * therefore keeps the scene at this many pixels, so a large display holds the frame rate and a
 * small canvas draws at full scale. The lower presets draw a smaller scene, which a phone can
 * afford.
 */
export const CLOUD_PIXELS = { low: 60_000, medium: 90_000, high: 100_000, ultra: 100_000 } as const;
/** The least share of the canvas that any preset draws. */
export const LOWEST_RENDER_SCALE = 0.25;
/**
 * The most device pixels that the demo draws for each CSS pixel. A quarter of the pixels of a page
 * on a display of two device pixels each keeps the final pass cheap, and the scene's own scale sets
 * the picture's sharpness.
 */
export const PIXEL_RATIO = 1;

/** The canvas's size in CSS pixels and the device pixels the engine draws for each. */
export interface CloudViewport {
	readonly width: number;
	readonly height: number;
	readonly pixelRatio: number;
}

/** The render scale that keeps a scene of `pixels` on a canvas the `viewport` describes. */
export function cloudRenderScale(viewport: CloudViewport, pixels: number): number {
	const canvas = Math.max(1, viewport.width * viewport.height * viewport.pixelRatio ** 2);
	return Math.min(1, Math.max(LOWEST_RENDER_SCALE, Math.sqrt(pixels / canvas)));
}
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

/** The day's grade: brighter middle tones over a low floor, with cool shadows and a warm high side. */
const DAY_GRADE = {
	lift: [0.05, 0.055, 0.075],
	gamma: [1.24, 1.24, 1.24],
	gain: [1, 1, 1],
	saturation: 0.88,
	splitToning: { shadows: '#8a90b0', highlights: '#ffd8a8', balance: 0.1, strength: 0.25 },
};
/**
 * The night's grade: a low floor and a cooler split tone keep the sky dark and the moonlight cool,
 * and the gain lifts the moonlit tops clear of it.
 */
const NIGHT_GRADE = {
	lift: [0.02, 0.02, 0.035],
	gamma: [1.06, 1.06, 1.06],
	gain: [1.1, 1.1, 1.14],
	saturation: 0.6,
	splitToning: { shadows: '#6a7488', highlights: '#c8d8ff', balance: 0.1, strength: 0.3 },
};
/** How many steps the grade takes from day to night: each is too small to see. */
export const GRADE_STEPS = 64;

/** A hex tint's channels from 0 to 1, as the display holds them, which is how a grade takes a tint. */
const displayTint = (hex: string): number[] =>
	[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);

/** The grade a share of the way from the day's to the night's, so nightfall fades with no jump. */
export function gradeAt(share: number): GradingSettings {
	const [day, night] = [DAY_GRADE, NIGHT_GRADE];
	const three = (a: readonly number[], b: readonly number[]) =>
		[0, 1, 2].map((k) => math.lerp(a[k] as number, b[k] as number, share)) as [
			number,
			number,
			number,
		];
	const tone = (a: string, b: string) => three(displayTint(a), displayTint(b));
	const [low, high] = [day.splitToning, night.splitToning];
	return {
		lift: three(day.lift, night.lift),
		gamma: three(day.gamma, night.gamma),
		gain: three(day.gain, night.gain),
		saturation: math.lerp(day.saturation, night.saturation, share),
		splitToning: {
			shadows: tone(low.shadows, high.shadows),
			highlights: tone(low.highlights, high.highlights),
			balance: math.lerp(low.balance, high.balance, share),
			strength: math.lerp(low.strength, high.strength, share),
		},
	};
}

/**
 * Sets the cloud steps that each preset draws, keeps the scene within the preset's pixel budget,
 * and keeps both in step with the preset and the canvas size. Low and Medium draw the flat layers,
 * and compatibility mode stops at Medium, so the demo asks for the physical sky's march on every
 * preset: a phone at Low would otherwise draw the analytic sky's smooth slab instead of a sea of
 * cloud. The steps and the scale follow the preset and the canvas alone, so a slow frame never
 * makes the clouds coarser under the player. Returns the call that a changed canvas size makes.
 */
export function applyCloudPreset(
	quality: Quality,
	viewport: CloudViewport,
): (viewport: CloudViewport) => void {
	// The engine's own cloud steps for each preset, so a page switch that set another count is
	// told apart from the preset's default. A page that asks for fewer steps keeps them, as the
	// image test does on a software GPU for a cheaper capture.
	const engineSteps = { low: 0, medium: 0, high: 32, ultra: 48 } as const;
	const asked = quality.settings.cloudSteps;
	const kept = asked !== engineSteps[quality.preset] ? asked : undefined;
	let scaled = Number.NaN;
	const resize = (view: CloudViewport) => {
		const scale = cloudRenderScale(view, CLOUD_PIXELS[quality.preset]);
		if (Math.abs(scale - scaled) < 0.005) return;
		scaled = scale;
		quality.set({ minRenderScale: scale, maxRenderScale: scale });
	};
	const fit = () => {
		const cloudSteps = kept ?? CLOUD_STEPS[quality.preset];
		if (
			quality.settings.cloudSteps !== cloudSteps ||
			!quality.settings.physicalSky ||
			quality.settings.maxPixelRatio !== PIXEL_RATIO
		)
			quality.set({ cloudSteps, physicalSky: true, maxPixelRatio: PIXEL_RATIO });
		scaled = Number.NaN;
		resize(viewport);
	};
	quality.onChange(fit);
	// The first frame needs the settings at once: an `onChange` comes only from a later change of
	// preset, and a page at Low would draw its planes until then.
	fit();
	return resize;
}
