// How the `Upscale` slot holds the trial word of the page's address: the ratio in thousandths, with
// the word's settings in the bits above it. The page writes it and the sketch thread reads it.

/** Reads the materials' maps one level finer. */
export const UPSCALE_FINER = 1 << 12;
/** Picks the levels of detail for the smaller picture. */
export const UPSCALE_SMALL = 1 << 13;
/** Draws the smaller picture with FXAA and the engine's own upscale, which keep no history. */
export const UPSCALE_PLAIN = 1 << 14;

/**
 * A canvas pixel's width over a drawn pixel's under the slot's `word`, by which the scene's shaders
 * read their maps: 1 without the temporal upscale, and half as much for maps one level finer.
 */
export function upscalePixelShare(word: number): number {
	if (word === 0 || word & UPSCALE_PLAIN) return 1;
	return 1000 / (word & 0xfff) / (word & UPSCALE_FINER ? 2 : 1);
}

/**
 * True where every choice by size on the screen follows the whole canvas, as the temporal upscale
 * rebuilds it, and not the smaller picture that the frame draws.
 */
export function upscaleMeasuresCanvas(word: number): boolean {
	return word !== 0 && !(word & (UPSCALE_PLAIN | UPSCALE_SMALL));
}
