// The types of the rules of KTX2 files that the engine and the asset tool share (ktx2.js).

import type { CompressedFormat } from './memory';

/** The data that a KTX2 file holds: Basis Universal's codecs of color, and UASTC HDR. */
export type Ktx2Codec = 'etc1s' | 'uastc' | 'uastc-hdr';

/** What the engine reads from a KTX2 file's header. */
export interface Ktx2Header {
	width: number;
	height: number;
	/** Layers: 1, or more for an array texture. */
	layers: number;
	/** Mip levels in the file, from level 0. */
	levels: number;
	codec: Ktx2Codec;
	/** True when the data has an alpha channel. */
	alpha: boolean;
	/** The color space that the file's transfer function names. */
	colorSpace: 'srgb' | 'linear';
}

/** A KTX2 file that the engine cannot load, with the reason in words. */
export declare class Ktx2Refusal extends Error {}

/**
 * Reads a KTX2 file's header and level index, and throws a `Ktx2Refusal` for a file that the engine
 * does not load. `itemBytes` is the most bytes that one texture may hold.
 */
export declare function readKtx2Header(file: Uint8Array, itemBytes: number): Ktx2Header;

/** A format that a KTX2 file's data becomes. */
export type Ktx2Format = CompressedFormat | 'rgba8unorm' | 'rgb9e5ufloat';

/** The families of compressed formats that a device samples. */
export interface FormatFamilies {
	/** ASTC 4 x 4, as phones, tablets and Apple GPUs have it. */
	astc?: boolean;
	/** BC7 and BC6H, as desktop GPUs have them. */
	bc?: boolean;
	/** ETC2, as phones and tablets have it. */
	etc2?: boolean;
}

/** What a KTX2 file's header says about its data. */
export type Ktx2Data = Pick<Ktx2Header, 'codec' | 'alpha' | 'width' | 'height'>;

/** The format that a KTX2 file's data becomes on a device with the compressed `families`. */
export declare function ktx2Format(
	families: FormatFamilies,
	data: Ktx2Data,
	webgl2?: boolean,
): Ktx2Format;
