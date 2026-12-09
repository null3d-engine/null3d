// Light maps in the baked light format, made in memory for the test sketches: the payloads and the
// metadata file each lie at a blob address, which `assets.loadLightMap` downloads.
import { toHalfFloat } from '../../../packages/engine/src/scene/half-float';

/** A blob address for some bytes, which the asset loader downloads. */
export function blobUrl(bytes: Uint8Array, type: string): string {
	return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
}

/** A light map's texels and its fields in the metadata file. */
export interface LightMapFile {
	width: number;
	height: number;
	/** The radiance's storage: three sRGB bytes a texel, or four half floats. The default is rgb8. */
	encoding?: 'rgb8' | 'rgba16float';
	/** The bake's scale of the radiance's linear values. The file leaves it out when it is not given. */
	scale?: number;
	/** The radiance's payload, or its blob address, which several files can share. */
	radiance: Uint8Array | string;
	/** The direction's payload at half the radiance's sides, or its blob address. */
	direction?: Uint8Array | string;
}

/** The blob address of a payload, or the address that the payload already has. */
const payload = (bytes: Uint8Array | string) =>
	typeof bytes === 'string' ? bytes : blobUrl(bytes, 'application/octet-stream');

/** The blob address of a light map's metadata file, with its payloads at addresses of their own. */
export function lightMapUrl(file: LightMapFile): string {
	const { width, height, encoding = 'rgb8', scale, radiance, direction } = file;
	const metadata = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width,
		height,
		encoding,
		...(scale !== undefined && { scale }),
		radianceFile: payload(radiance),
		...(direction !== undefined && {
			directionWidth: width / 2,
			directionHeight: height / 2,
			directionFile: payload(direction),
		}),
	};
	return blobUrl(new TextEncoder().encode(JSON.stringify(metadata)), 'application/json');
}

/** The linear value of an sRGB byte. */
function linearOf(byte: number): number {
	const c = byte / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * An `rgba16float` radiance payload of the linear values of three sRGB bytes a texel, times
 * `scale`: the texels that an 8-bit map at that scale holds when its load stores the scaled values.
 */
export function halfRadiance(srgb: Uint8Array, scale = 1): Uint8Array {
	const halves = new Uint16Array((srgb.length / 3) * 4);
	for (let from = 0, at = 0; at < halves.length; at += 4, from += 3) {
		for (let c = 0; c < 3; c++)
			halves[at + c] = toHalfFloat(linearOf(srgb[from + c] as number) * scale);
		halves[at + 3] = toHalfFloat(1);
	}
	return new Uint8Array(halves.buffer);
}

/**
 * An `rgba16float` radiance payload with a square block of its texels set to one linear color, alpha
 * 1: a value that an 8-bit map cannot hold, such as a texel a bake leaves slightly negative.
 */
export function withHalfBlock(
	payload: Uint8Array,
	width: number,
	[first, top, side]: readonly [number, number, number],
	rgb: readonly [number, number, number],
): Uint8Array {
	const out = new Uint8Array(payload);
	const halves = new Uint16Array(out.buffer);
	for (let y = top; y < top + side; y++)
		for (let x = first; x < first + side; x++) {
			const at = (y * width + x) * 4;
			for (let c = 0; c < 3; c++) halves[at + c] = toHalfFloat(rgb[c] as number);
			halves[at + 3] = toHalfFloat(1);
		}
	return out;
}
