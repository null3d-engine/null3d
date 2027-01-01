// The pixels of a canvas in 16-bit floats, which holds light brighter than white, as RGBA8 rows.
import { halfToFloat } from './half';

/**
 * The rows of an `rgba16float` texture as tightly packed RGBA8 rows, where light brighter than
 * white is dimmed to white and keeps its hue, and the brightest color channel that the rows hold.
 */
export function fromHalfRows(
	mapped: Uint8Array,
	alignedRow: number,
	width: number,
	height: number,
): { pixels: Uint8Array; brightest: number } {
	const halves = new DataView(mapped.buffer, mapped.byteOffset, mapped.byteLength);
	const pixels = new Uint8Array(width * height * 4);
	let brightest = 0;
	const texel = [0, 0, 0, 0];
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			for (let c = 0; c < 4; c++)
				texel[c] = halfToFloat(halves.getUint16(y * alignedRow + (x * 4 + c) * 2, true));
			const [r = 0, g = 0, b = 0] = texel;
			const most = Math.max(r, g, b);
			brightest = Math.max(brightest, most);
			// A clip of each channel alone would turn a bright orange into yellow.
			for (let c = 0; c < 4; c++) {
				const value = (texel[c] as number) / (c < 3 ? Math.max(most, 1) : 1);
				pixels[(y * width + x) * 4 + c] = Math.round(Math.min(Math.max(value, 0), 1) * 255);
			}
		}
	return { pixels, brightest };
}
