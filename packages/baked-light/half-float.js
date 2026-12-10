// 32-bit floats as the 16-bit floats of half-float textures, rounded to the nearest half float,
// with ties to even, as the GPU rounds them, and the float that a half float's bits give. A value
// past the largest half float, 65,504, becomes that largest value, as Chrome stores it on a Mac's
// GPU: an infinite texel would turn into black in the tone mapping, and spread through any filter
// that reads it.
//
// The engine's textures, its light-map reader and the light-map figures all convert through this
// module, which imports nothing, so Node runs it as it stands in the asset tool.

const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);

/** The bits of the largest finite half float, 65,504, without the sign. */
const LARGEST = 0x7bff;

/**
 * The bits of the half float nearest to `value`, no larger than the largest finite one.
 *
 * @param {number} value
 * @returns {number}
 */
export function toHalfFloat(value) {
	float[0] = value;
	const word = /** @type {number} */ (bits[0]);
	const sign = (word >>> 16) & 0x8000;
	const exponent = ((word >>> 23) & 0xff) - 127 + 15;
	let mantissa = word & 0x7fffff;
	if (exponent === 128 + 15 && mantissa !== 0) return sign | 0x7e00;
	if (exponent >= 0x1f) return sign | LARGEST;
	if (exponent <= 0) {
		// Below the smallest normal half float: a subnormal, or zero.
		if (exponent < -10) return sign;
		mantissa |= 0x800000;
		const shift = 14 - exponent;
		return sign | roundShift(mantissa, shift);
	}
	// A carry out of the mantissa raises the exponent, as it should, up to the largest value.
	return sign | Math.min((exponent << 10) + roundShift(mantissa, 13), LARGEST);
}

/**
 * `value` shifted right by `shift` bits, rounded to the nearest, with ties to even.
 *
 * @param {number} value
 * @param {number} shift
 * @returns {number}
 */
function roundShift(value, shift) {
	const kept = value >>> shift;
	const rest = value & ((1 << shift) - 1);
	const half = 1 << (shift - 1);
	return rest > half || (rest === half && (kept & 1) === 1) ? kept + 1 : kept;
}

/**
 * The float that a 16-bit float's bits give.
 *
 * @param {number} half
 * @returns {number}
 */
export function halfToFloat(half) {
	const sign = (half & 0x8000) === 0 ? 1 : -1;
	const exponent = (half >> 10) & 0x1f;
	const mantissa = half & 0x3ff;
	if (exponent === 0) return sign * mantissa * 2 ** -24;
	if (exponent === 31) return mantissa === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
	return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}
