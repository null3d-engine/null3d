// The build-ahead page's result, which its test and the page share.

/** The sketch's message that names a preset whose settings the add-on feature was given ahead. */
export const FOLLOWED_MESSAGE = 'followed';

/** What the build-ahead page reports once the calibration ended. */
export type BuildAheadResult = {
	/** The GPU path that the engine took. */
	tier: string;
	/** The preset that runs, and the one that the calibration began from. */
	preset: string;
	from: string | null;
	/**
	 * False where the engine builds nothing ahead: a WebGL2 context without background compiles,
	 * as on a software GPU.
	 */
	buildsAhead: boolean;
	/** Each preset whose settings the add-on feature was given for a frame built ahead, sorted. */
	followed: string[];
};
