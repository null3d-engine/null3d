// The GPU memory of a texture, by the rules that the engine and the asset tool share: the mip
// levels of a full chain, and the bytes of a texture's levels in each GPU format. The engine's
// texture store and KTX2 loader count bytes with this code, and the asset tool's `assets budget`
// and `assets optimize` count a scene's texture memory with it too, so the two never disagree.
// The core counts the same bytes for its memory figures (`format::layer_bytes` in
// `crates/null3d-gpu/src/drawlist.rs`), and a test keeps the two tables equal.
//
// The module imports nothing and runs no code at its load, so Node runs it as it stands in the
// asset tool, and a bundle that does not call it drops it.

/** Texels on each side of a block of every compressed format. */
export const BLOCK = 4;

/**
 * Bytes of one 4 x 4 block of each compressed format.
 *
 * @type {Readonly<Record<import('./memory').CompressedFormat, number>>}
 */
export const BLOCK_BYTES = {
	'astc-4x4-unorm': 16,
	'bc6h-rgb-ufloat': 16,
	'bc7-rgba-unorm': 16,
	'etc2-rgb8unorm': 8,
	'etc2-rgba8unorm': 16,
};

/**
 * Bytes of one texel of each uncompressed format.
 *
 * @type {Readonly<Record<import('./memory').UncompressedFormat, number>>}
 */
export const TEXEL_BYTES = {
	rgba8unorm: 4,
	rgba16float: 8,
	rgb9e5ufloat: 4,
};

/**
 * The mip levels of a full chain, from a texture's size down to one texel.
 *
 * @param {number} width
 * @param {number} height
 */
export function fullChain(width, height) {
	return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

/**
 * The GPU bytes of a texture's first `levels` mip levels, times its layers: each level in whole
 * 4 x 4 blocks of a compressed format, which round up at the small levels, or in texels of an
 * uncompressed one. Throws a TypeError for a format the engine does not have.
 *
 * @param {import('./memory').TextureMemoryFormat} format
 * @param {number} width
 * @param {number} height
 * @param {number} layers
 * @param {number} levels
 */
export function textureBytes(format, width, height, layers, levels) {
	const texel = TEXEL_BYTES[/** @type {import('./memory').UncompressedFormat} */ (format)];
	const block = BLOCK_BYTES[/** @type {import('./memory').CompressedFormat} */ (format)];
	if (texel === undefined && block === undefined)
		throw new TypeError(`the engine has no texture format "${format}"`);
	let bytes = 0;
	for (let level = 0; level < levels; level++) {
		const across = Math.max(1, width >> level);
		const down = Math.max(1, height >> level);
		bytes +=
			texel === undefined
				? Math.ceil(across / BLOCK) * Math.ceil(down / BLOCK) * /** @type {number} */ (block)
				: across * down * texel;
	}
	return bytes * layers;
}
