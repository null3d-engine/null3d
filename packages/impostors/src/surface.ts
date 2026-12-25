// The surface atlas of an impostor bake: the normal and the depth of every texel of every view,
// beside the color atlas. The card material reads red and green as the normal's parts across and up
// the view's picture, blue as the depth from the view's front to its back, and alpha as the distance
// from the view's outline. The color atlas's alpha holds the normal's part toward the viewer.
// The material lights the card with the normal, so the bake stores the surface instead of shading
// it. The three parts stay apart so that a smaller level of the atlas holds their mean: its length
// tells how far the leaves under a texel differ, and the card dims the sun by it.

import type { Direction } from './octahedral';

/** A part of a normal, from -1 to 1, as the byte from 0 to 255 that an impostor's atlas stores. */
export function normalByte(part: number): number {
	return Math.max(0, Math.min(255, Math.round((part * 0.5 + 0.5) * 255)));
}

/** The part of a normal, from -1 to 1, that a byte of an impostor's atlas holds. */
export function normalPart(byte: number): number {
	return (byte / 255) * 2 - 1;
}

/**
 * Writes the surface atlas's texel for a point of a view: the normal's x and y in the view's space,
 * where x and y lie across and up the picture and z points at the viewer, the point's depth from
 * the view's front, 0, to its back, 1, and its place about the view's outline: one half on the
 * outline, more inside the object and less outside. `out` takes the four bytes, and is returned, so
 * a bake writes one buffer without allocating.
 *
 * Give a normal of length 1, or the mean of several, which is shorter. Its z goes into the color
 * atlas's alpha, as the byte `Math.round((z * 0.5 + 0.5) * 255)`.
 *
 * @category api/impostors
 */
export function encodeImpostorSurface(
	normal: Direction,
	depth: number,
	outline = 1,
	out: Uint8Array = new Uint8Array(4),
): Uint8Array {
	out[0] = normalByte(normal[0]);
	out[1] = normalByte(normal[1]);
	out[2] = Math.max(0, Math.min(255, Math.round(depth * 255)));
	out[3] = Math.max(0, Math.min(255, Math.round(outline * 255)));
	return out;
}
