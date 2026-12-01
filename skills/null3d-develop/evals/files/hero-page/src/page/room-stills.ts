// The stills of the presets stop: one picture of the room's view at each quality preset, for each
// screen shape and colour mode. The poster script renders them, and the band overlay shows them
// beside the device's own live view. Both read the names and sizes from here.

/** The bands, lightest first: the governor's lowest tier, then the four presets. */
export const BANDS = ['lowest', 'low', 'medium', 'high', 'ultra'] as const;
export type Band = (typeof BANDS)[number];
export const BAND_NAMES: Readonly<Record<Band, string>> = { lowest: 'Lowest', low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

/**
 * Each shape's still, in CSS pixels and the pixel ratio it renders at. The wide still is wider than
 * any common screen and the phone still taller than any common phone, so each covers the screen
 * when it fits the side that the lens keeps fixed: the height on wide screens, the width on tall.
 */
export const STILL = {
	wide: { width: 1760, height: 800, dpr: 1 },
	phone: { width: 360, height: 900, dpr: 2 },
} as const;
export type StillShape = keyof typeof STILL;

export const stillUrl = (band: Band, shape: StillShape, mode: 'day' | 'night') => `/posters/room-${band}-${shape}-${mode}.webp`;
