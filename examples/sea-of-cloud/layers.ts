// The sea-of-cloud demo's scene: four cloud layers at their real heights above the ground, the sun's
// path, the camera's place and look, and the steps and budget that each preset takes. The sketch
// builds the sky and runs the clock on them (./sketch.ts).
import type { CloudLayer, TimeOfDayOptions } from '@null3d/engine';
import { START } from './panel';

/** The sun's path turned about +Y, so that it sets a little right of the view's middle. */
export const DAY: TimeOfDayOptions = { heading: -0.25, model: 'physical' };
/** Where the camera stands, in the scene's units. The sky's altitude lifts it over the sea. */
export const EYE = [0, 0, 0] as const;
/**
 * A point a metre ahead and a little below the horizon, so a drag turns the view in place and the
 * sea fills the lower part of the view.
 */
export const TARGET = [-0.997, -0.08, 0] as const;
/**
 * The clouds' march steps on each preset. The sky is the whole scene, so each preset takes the next
 * preset's steps: 32 on Medium and 48 on High, and 64 on Ultra, above the engine's highest.
 */
export const CLOUD_STEPS = { low: 16, medium: 32, high: 48, ultra: 64 } as const;
/**
 * The layered clouds' GPU time in each frame on a desktop at High, in ms, which the clouds' budget
 * reports. The engine does not measure the clouds; it scales this figure into the budget that the
 * governor spends. On a Mac at 1280 by 720 the clouds' pass took 7.4 to 8.0 ms.
 */
export const CLOUD_MS = 7.5;
/** The lowest share of a preset's steps that the frame-budget governor cuts the clouds to. */
export const CLOUD_FLOOR = 0.5;
/**
 * The stops that the exposure opens by at dusk, as a timelapse camera's does, so the blue hour shows
 * its colours. The sky past sunset is about a hundred times darker than at sunset, more than the
 * hour's own exposure makes up for.
 */
export const DUSK_STOPS = 3.5;
/**
 * The stops that the exposure opens by once night has fallen, so the moonlit sea reads as the eye
 * would see it. The physical sky's night exposure keeps the stars and the moon's sky honest, and a
 * timelapse camera holds its shutter open longer under the moon.
 */
export const NIGHT_STOPS = 4.5;
/** Seconds between two posts of the panel while its hour moves by itself. */
export const PANEL_EVERY = 0.5;

/** A layer whose depth, cover and size the panel sets. */
export type SizedLayer = CloudLayer & { thickness: number; coverage: number; size: number };

/**
 * The scene's four layers: a sea of stratocumulus, cumulus towers that rise from it, storm towers
 * whose old tops spread into anvils, and a thin sheet of cirrus. The panel sets the depths, the
 * cover and the sizes of the three bodies; the rest stay as here. Cirrus is a sheet, so it takes no
 * depth.
 */
export const sea = {
	kind: 'stratocumulus',
	base: 1500,
	thickness: START.seaDepth,
	coverage: START.cover,
	size: 1800,
} satisfies CloudLayer as SizedLayer;
export const towers = {
	kind: 'cumulus',
	base: 1200,
	thickness: START.towerDepth,
	coverage: 0.5,
	towers: 0.4,
	top: 4800,
	lifetime: 1200,
	size: 2600,
} satisfies CloudLayer as SizedLayer;
export const storms = {
	kind: 'cumulonimbus',
	base: 1200,
	thickness: START.stormDepth,
	coverage: 0.18,
	towers: 1,
	top: 10500,
	lifetime: 2400,
	size: 12000,
} satisfies CloudLayer as SizedLayer;
export const high = {
	kind: 'cirrus',
	base: 9000,
	thickness: 0,
	coverage: 0.4,
	size: 3000,
	opacity: 0.5,
} satisfies CloudLayer as SizedLayer;

/** The four layers in the engine's order: the sea, its towers, the storms and the high sheet. */
export const LAYERS = [sea, towers, storms, high];
