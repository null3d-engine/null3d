// 16-bit floats, as a readback's bytes hold them.

/** A half float as a number, for the bytes that the readback gives. */
export function halfToFloat(half: number): number {
	const sign = half & 0x8000 ? -1 : 1;
	const exponent = (half >> 10) & 0x1f;
	const mantissa = half & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (mantissa / 1024);
	if (exponent === 31) return mantissa === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + mantissa / 1024);
}
