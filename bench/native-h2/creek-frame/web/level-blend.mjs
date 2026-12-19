// Judges how a GPU blends two mip levels, from the pixels of a row whose level of detail rises
// evenly from left to right. The levels alternate black and white, so a pixel's value is the share
// of the farther level.

/**
 * The pixels that one level of detail takes, and the pixels that share one level of detail: one
 * quad's width, so the derivatives inside a quad are exact.
 */
export const PER_LEVEL = 160;
export const STEP = 2;
/** The levels that one row crosses. */
export const LEVELS_DRAWN = 5;

/** A row follows the standard when no share is this far from an even blend. */
const EVEN = 0.05;
/** A row takes one level when its whole blend fits in this part of the way between two levels. */
const SNAP = 0.1;

/**
 * How one row blends: the share of the farther level at each fraction between two levels, as the
 * mean over the levels, and the part of the way over which the blend changes. `valueAt` gives the
 * value of the pixel at a distance from the row's left end, from 0 to 255.
 */
export function rowOf(name, valueAt) {
	const sums = new Array(PER_LEVEL / STEP).fill(0);
	const counts = sums.map(() => 0);
	for (let x = 0; x < PER_LEVEL * LEVELS_DRAWN; x += STEP) {
		const value = valueAt(x) / 255;
		const at = (x % PER_LEVEL) / STEP;
		sums[at] += Math.floor(x / PER_LEVEL) % 2 ? 1 - value : value;
		counts[at]++;
	}
	const curve = sums.map((sum, at) => sum / counts[at]);
	const reaches = (share) => {
		const index = curve.findIndex((value) => value > share);
		return index < 0 ? 1 : index / curve.length;
	};
	const [blendFrom, blendTo] = [reaches(0.02), reaches(0.98)];
	const apart = Math.max(...curve.map((share, k) => Math.abs(share - k / curve.length)));
	const verdict =
		apart <= EVEN
			? 'blends evenly'
			: blendTo - blendFrom <= SNAP
				? 'takes one level'
				: 'blends in part';
	return { name, verdict, apart, blendFrom, blendTo, curve };
}

/** One row's verdict and figures as a line of text, with the share at each tenth of the way. */
export function describeRow({ name, verdict, apart, blendFrom, blendTo, curve }) {
	const tenths = [1, 2, 3, 4, 5, 6, 7, 8, 9]
		.map((k) => curve[(k * curve.length) / 10].toFixed(2))
		.join(' ');
	return `${name.padEnd(52)} ${verdict.padEnd(15)} apart ${apart.toFixed(2)}, from ${blendFrom.toFixed(2)} to ${blendTo.toFixed(2)} | ${tenths}`;
}
