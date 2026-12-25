// What the page of a distance band's fade in play reports, for the page and its browser test.

/** The sketch's message that moves a sphere into its band's fade, or adds one there: `move` or `add`. */
export const CROSS_MESSAGE = 'cross';
/** The sketch's message once the sphere stands in the fade, with whether its bands fade. */
export const CROSSED_MESSAGE = 'crossed';

/** How a sphere reaches the fade: one that stood before its band moves in, or a new one appears. */
export type FadeCross = 'move' | 'add';

/** The page's result. */
export type FadeInPlayResult = {
	tier: string;
	preset: string;
	/** True when the preset fades each edge of a distance band. */
	fades: boolean;
	/** The draws that the frames skipped while the sphere crossed, as their programs still built. */
	skippedDraws: number;
	/** The pipelines that the frames built while the sphere crossed. */
	pipelines: number;
	/** The pixels of the sphere's color in a frame after the crossing. */
	spherePixels: number;
	/** That frame as a PNG data URL, for the test's report. */
	picture: string;
};
