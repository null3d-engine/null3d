/** The largest half-precision number. */
const HALF_MOST = 65_504;
/** The exponent of the smallest half-precision numbers that keep all their bits. */
const HALF_LEAST_EXPONENT = -14;
/** The bits of a half-precision number after its first. */
const HALF_BITS = 10;

/**
 * Rounds a number to half precision, as a half-float texture does. `Math.f16round` gives the same,
 * but some browsers that the engine supports do not have it.
 */
export function roundToHalf(value: number): number {
	const size = Math.abs(value);
	if (!(size > 0 && size < Number.POSITIVE_INFINITY)) return value;
	const exponent = Math.max(Math.floor(Math.log2(size)), HALF_LEAST_EXPONENT);
	const step = 2 ** (exponent - HALF_BITS);
	const steps = size / step;
	const nearest = Math.round(steps);
	// A number halfway between two goes to the even one.
	const even = nearest - steps === 0.5 && nearest % 2 === 1 ? nearest - 1 : nearest;
	const half = even * step;
	return Math.sign(value) * (half > HALF_MOST ? Number.POSITIVE_INFINITY : half);
}
