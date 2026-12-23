// The build-ahead page's result, which its test and the page share.

/** The sketch's message that names a preset whose settings the add-on feature was given. */
export const FOLLOWED_MESSAGE = 'followed';

/** What the build-ahead page reports once the calibration ended. */
export type BuildAheadResult = {
	/** The GPU path that the engine took. */
	tier: string;
	/** The preset that runs. */
	preset: string;
	/** Each preset whose settings the add-on feature was given, sorted. */
	followed: string[];
};
