/** The largest half-precision number. */
const HALF_MOST = 65_504;
/** The exponent of the smallest half-precision numbers that keep all their bits. */
const HALF_LEAST_EXPONENT = -14;
/** The bits of a half-precision number after its first. */
const HALF_BITS = 10;

/** One number on its way through the rounding. */
const single = new Float64Array(1);

/**
 * Rounds a number to half precision, as a half-float texture does. `Math.f16round` gives the same,
 * but some browsers that the engine supports do not have it.
 */
export function roundToHalf(value: number): number {
	single[0] = value;
	roundHalves(single);
	return single[0] as number;
}

/**
 * Rounds each number of a list to half precision, in place. The list carries the fractions, since a
 * call that answered one would make a number object, so a page may set the wind in every frame.
 */
export function roundHalves(list: Float64Array): void {
	for (let k = 0; k < list.length; k++) {
		const value = list[k] as number;
		const size = Math.abs(value);
		if (!(size > 0 && size < Number.POSITIVE_INFINITY)) continue;
		const exponent = Math.max(Math.floor(Math.log2(size)), HALF_LEAST_EXPONENT);
		const step = 2 ** (exponent - HALF_BITS);
		const steps = size / step;
		const nearest = Math.round(steps);
		// A number halfway between two goes to the even one.
		const even = nearest - steps === 0.5 && nearest % 2 === 1 ? nearest - 1 : nearest;
		const half = even * step;
		list[k] = Math.sign(value) * (half > HALF_MOST ? Number.POSITIVE_INFINITY : half);
	}
}
