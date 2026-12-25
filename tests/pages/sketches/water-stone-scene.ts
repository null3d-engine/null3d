// The scene of the pillars in the water, in numbers that the sketch draws and its test works from.

/** The camera's place, the point that it looks at, and its upright field of view in degrees. */
export const EYE: [number, number, number] = [0, 2.2, 3.6];
export const TARGET: [number, number, number] = [0, -0.4, 0];
export const FOV = 40;
/** The depth of the bed, in meters. */
export const BED = 1.6;
/** The height of one stripe, in meters. */
export const STRIPE = 0.1;
/** The pillars: each one's middle, its width and the height of its top over the water. */
export const PILLARS = [
	{ x: -0.6, z: 0, width: 0.7, top: 0.2 },
	{ x: 0.6, z: 0, width: 0.7, top: -0.4 },
] as const;
