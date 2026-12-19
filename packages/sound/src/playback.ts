// What the page's half and the native host's half of the add-on do alike: when a play starts, how
// long a replaced play fades, and where each voice of a loop starts. The module touches no browser
// call, so both halves load it.

/**
 * How long after its play message a shot's file starts, in seconds, so the mixer has taken the
 * play's level, place and pitch before the first sample sounds.
 */
export const SHOT_DELAY = 0.02;
/**
 * How long a newer play waits for the play that it replaces to fade, in milliseconds, before the
 * mixer takes the newer play's values: the voice is shared, so its level jumps only once silent.
 */
export const SHOT_SWAP_MS = 60;
/** How long a removed voice keeps playing, so its fade ends before it goes, in milliseconds. */
export const RELEASE_MS = 200;

/** The part of a decoded file that holds sound, past the codec's padding, in seconds. */
export interface SoundPart {
	readonly start: number;
	readonly end: number;
}

/**
 * Where voice `v`, the `k`th of its sound, starts in a loop, in seconds. Each voice starts at its
 * own point, so two voices of one file never sound in step.
 */
export function loopOffset(part: SoundPart, k: number, v: number): number {
	return part.start + (part.end - part.start) * ((k * 0.618034 + v * 0.1) % 1);
}
