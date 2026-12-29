// The pixels of a canvas in 16-bit floats, which holds light brighter than white, as RGBA8 rows.
import { halfToFloat } from './half';

/**
 * The rows of an `rgba16float` texture as tightly packed RGBA8 rows, where light brighter than
 * white is white, and the brightest color channel that the rows hold.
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
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width * 4; x++) {
			const value = halfToFloat(halves.getUint16(y * alignedRow + x * 2, true));
			if (x % 4 !== 3) brightest = Math.max(brightest, value);
			pixels[y * width * 4 + x] = Math.round(Math.min(Math.max(value, 0), 1) * 255);
		}
	return { pixels, brightest };
}
