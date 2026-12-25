import { FORMAT_CANVAS, FORMAT_RGBA8_UNORM_SRGB } from '../generated/gpu';

/**
 * True when the scene color of a format holds HDR color, which the final pass tone maps. The two
 * 8-bit formats hold display color, which the scene's own shaders tone map: the canvas's, and the
 * one that encodes sRGB itself, so that smoothed edges average light.
 */
export function holdsHdr(format: number): boolean {
	return format !== FORMAT_CANVAS && format !== FORMAT_RGBA8_UNORM_SRGB;
}
