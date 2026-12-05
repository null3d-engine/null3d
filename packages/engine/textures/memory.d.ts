// The types of the texture byte counts that the engine and the asset tool share (memory.js), which
// is plain JavaScript, so that Node runs it as it stands in the asset tool.

/** A compressed GPU format, which stores blocks of 4 x 4 texels. */
export type CompressedFormat =
	| 'astc-4x4-unorm'
	| 'bc6h-rgb-ufloat'
	| 'bc7-rgba-unorm'
	| 'etc2-rgb8unorm'
	| 'etc2-rgba8unorm';

/** An uncompressed GPU format of a texture. */
export type UncompressedFormat = 'rgba8unorm' | 'rgba16float' | 'rgb9e5ufloat';

/** Every GPU format that a texture of the engine has. */
export type TextureMemoryFormat = CompressedFormat | UncompressedFormat;

/** Texels on each side of a block of every compressed format. */
export declare const BLOCK: 4;

/** Bytes of one 4 x 4 block of each compressed format. */
export declare const BLOCK_BYTES: Readonly<Record<CompressedFormat, number>>;

/** Bytes of one texel of each uncompressed format. */
export declare const TEXEL_BYTES: Readonly<Record<UncompressedFormat, number>>;

/** The mip levels of a full chain, from a texture's size down to one texel. */
export declare function fullChain(width: number, height: number): number;

/**
 * The GPU bytes of a texture's first `levels` mip levels, times its layers. Throws a TypeError for a
 * format the engine does not have.
 */
export declare function textureBytes(
	format: TextureMemoryFormat,
	width: number,
	height: number,
	layers: number,
	levels: number,
): number;
