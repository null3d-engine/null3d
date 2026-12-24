// What the page of many scene passes draws, for its sketch, its page and its spec: the color that
// each pass clears its texture to, and the place of the plane that shows it.

/** The scene passes that a scene can add: every view but the camera's. */
export const PASSES = 31;
/** The values that a color channel of a pass takes, from 0 to 255. */
export const LEVELS = [0, 70, 140, 255] as const;
/** The planes in a row of the grid, and its rows. */
const ACROSS = 8;
const ROWS = 4;

/** The level of each color channel of pass `k`. No two passes share the three. */
export function passLevels(k: number): [number, number, number] {
	return [k % 4, (k >> 2) % 4, k >> 4];
}

/** The middle of pass `k`'s plane, from the image's top left corner, as shares of its size. */
export function planeCenter(k: number): [number, number] {
	return [((k % ACROSS) + 0.5) / ACROSS, (Math.floor(k / ACROSS) + 0.5) / ROWS];
}
