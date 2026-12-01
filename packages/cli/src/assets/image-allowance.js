// The decoded bytes that one image file may make, shared by the asset tool's image reader and the
// fuzz harness's allocation guard, so a hand-made file and a fuzzed one meet the same limit. The
// asset tool's public entry point does not re-export it: only the reader and the harness use it.

/** The most bytes that one image file may decode to, whatever its format's expansion works out to. */
export const IMAGE_ALLOWANCE_MOST = 1024 * 1024 * 1024;

/**
 * The most bytes of pixels that a byte of a compressed image may hold, by the readers' own bounds:
 * deflate's 1,032 to 1, and the 4 bytes of an RGBA texel for each 2-byte sample of the deepest PNG.
 * A run-length TGA reaches 512, and a JPEG's blocks code at least 28 pixels a byte.
 */
export const IMAGE_EXPANSION = 4096;

/**
 * The bytes that an image file of `bytes` bytes may decode to: the engine's model allowance, or the
 * compressed format's own expansion, up to the cap. The model allowance is the one that
 * `modelAllowance` in `packages/engine/src/scene/file-limits.ts` gives. That module is not a package
 * entry point, so its figures are repeated here, and `tests/lib/fuzz/report.test.ts` checks the two
 * agree.
 *
 * @param {number} bytes
 */
export function imageAllowance(bytes) {
	const model = Math.min(IMAGE_ALLOWANCE_MOST, 64 * 1024 * 1024 + 32 * bytes);
	return Math.min(IMAGE_ALLOWANCE_MOST, Math.max(model, IMAGE_EXPANSION * bytes));
}
