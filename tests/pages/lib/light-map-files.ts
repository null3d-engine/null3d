// Light maps in the baked light format, made in memory for the test sketches: the payloads and the
// metadata file each lie at a blob address, which `assets.loadLightMap` downloads.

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
