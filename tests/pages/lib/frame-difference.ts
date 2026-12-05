// Pixel comparisons of the frames that a test page reads back from the engine.

/** A frame that a page reads back, as the engine gives it. */
export interface Frame {
	width: number;
	height: number;
	pixels: Uint8Array;
}

/** A channel that differs from another frame's by more than this counts the pixel as changed. */
export const CHANNEL_STEP = 4;

/** The pixels of `frame` with any color channel more than a step from `other`'s. */
export function changedPixels(frame: Frame, other: Frame): number {
	let count = 0;
	for (let at = 0; at < frame.pixels.length; at += 4)
		for (let c = 0; c < 3; c++)
			if (
				Math.abs((frame.pixels[at + c] as number) - (other.pixels[at + c] as number)) > CHANNEL_STEP
			) {
				count++;
				break;
			}
	return count;
}

/** The share of the pixels of `frame` with any color channel more than a step from `other`'s. */
export function changedShare(frame: Frame, other: Frame): number {
	return changedPixels(frame, other) / (frame.width * frame.height);
}

/** The mean and the largest difference of a color channel between two frames, in 8-bit steps. */
export function difference(frame: Frame, other: Frame): { mean: number; max: number } {
	let sum = 0;
	let max = 0;
	for (let at = 0; at < frame.pixels.length; at += 4)
		for (let c = 0; c < 3; c++) {
			const step = Math.abs((frame.pixels[at + c] as number) - (other.pixels[at + c] as number));
			sum += step;
			if (step > max) max = step;
		}
	return { mean: sum / ((frame.pixels.length / 4) * 3), max };
}
