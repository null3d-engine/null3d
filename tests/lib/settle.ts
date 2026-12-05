// Whether two readbacks settle a picture: they must come from different frames and hold the same
// pixels. Two readbacks of one frame are one picture, so they say nothing about a scene that is
// still settling.

/** A capture that a page read back: the sketch frame it shows, and its pixels. */
export interface Readback {
	frame: number;
	pixels: Uint8Array;
}

/**
 * True when `current` comes after `previous` and holds the same pixels. A later frame of the same
 * pixels shows that the scene has settled between them; the same frame twice does not.
 */
export function settledBy(previous: Readback, current: Readback): boolean {
	if (current.frame <= previous.frame) return false;
	if (current.pixels.length !== previous.pixels.length) return false;
	for (let k = 0; k < current.pixels.length; k++)
		if (current.pixels[k] !== previous.pixels[k]) return false;
	return true;
}
