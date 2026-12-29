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
/** The balls under the water, which it finds in the picture's depth: each one's middle and radius. */
export const BALLS = [
	{ x: -0.6, y: -0.62, radius: 0.5 },
	{ x: 0.6, y: -1, radius: 0.5 },
] as const;
/** The bands of a ball from its top down, each a little redder than the one before. */
export const BANDS = 12;
/** The two views of the balls: from above, and low over the water. */
export const BALL_EYES = { high: [0, 2.2, 3.6], low: [0, 0.6, 3.6] } as const;
