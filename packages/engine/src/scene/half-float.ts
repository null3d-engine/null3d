// 32-bit floats as the 16-bit floats of half-float textures, and back, through the conversions that
// the light-map module shares with the asset tool, so one rounding serves every texture.

import { toHalfFloat } from '@null3d/baked-light/half-float';

export { halfToFloat, toHalfFloat } from '@null3d/baked-light/half-float';

/** Writes each value of `from` into `to` as a half float. */
export function toHalfFloats(from: Float32Array, to: Uint16Array, at = 0): void {
	for (let k = 0; k < from.length; k++) to[at + k] = toHalfFloat(from[k] as number);
}
