// Where the wetness page's panels stand, which its sketch places and its page reads.

/** The panels, one for each column, from the left. */
export const PANELS = [
	'dry',
	'wet',
	'porosity 0',
	'porosity 1',
	'waterline',
	'by hand',
	'by weather',
	'custom dry',
	'custom wet',
	'smooth dry',
	'smooth wet',
] as const;
export type Panel = (typeof PANELS)[number];

/** The world place of the middle of panel `k`. */
export const panelX = (k: number) => (k - (PANELS.length - 1) / 2) * 0.64;

/** The camera's world height, in the middle of the view, and the world height that the view shows. */
export const CAMERA_Y = 1;
export const VIEW_HEIGHT = 4;

/** The world height of the water, and the band above it that dries. */
export const WATER_LEVEL = 0;
export const WATER_BAND = 1.5;

/**
 * The places on a panel that the page reads, as steps from the panel's middle and world heights: two
 * texels of the checker, one below the water, one in the damp band and one far above both.
 */
export const PLACES = {
	left: [-0.125, 1.95],
	right: [0.125, 1.95],
	below: [0, -0.5],
	damp: [0, 0.5],
	far: [0, 2.6],
} as const;
