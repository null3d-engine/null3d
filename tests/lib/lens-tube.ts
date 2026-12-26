// The measure of the lens kit's streak around an upright tube, for its test.

/** Half the tube's width, as a share of the view's height. */
export const TUBE_HALF = 0.012;

export interface Streak {
	/** The streak's light right beside the tube. */
	beside: number;
	/** How much the light grows again on its way out from the tube, as a share of that light. */
	stripes: number;
	/** How far from the tube the light first falls to half, as a share of the view's height. */
	reach: number;
}

/**
 * The streak to the right of the tube in a square picture of `rows` pixels, from the mean `light` of
 * the rows around the middle. A streak without stripes only falls on its way out.
 */
export function streakOf(light: Float32Array, rows: number): Streak {
	const start = Math.ceil(rows / 2 + TUBE_HALF * rows) + 1;
	const half = Math.floor(rows / 10);
	const profile = Array.from({ length: rows - start }, (_, x) => {
		let sum = 0;
		for (let y = rows / 2 - half; y < rows / 2 + half; y++) sum += light[y * rows + start + x]!;
		return sum / (2 * half);
	});
	const beside = profile[0]!;
	let rise = 0;
	for (let x = 1; x < profile.length; x++) rise += Math.max(profile[x]! - profile[x - 1]!, 0);
	const halved = profile.findIndex((value) => value < beside / 2);
	return { beside, stripes: rise / beside, reach: (halved < 0 ? profile.length : halved) / rows };
}
