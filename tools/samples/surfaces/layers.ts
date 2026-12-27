// Packs scanned surfaces into the texture arrays that a scene's surfaces share, one layer for each
// surface. A shader then draws any of them with one material's textures, so the draws of a whole town
// share their textures.
//
// It needs ffmpeg, which reads the maps, sizes them and joins their planes. The asset tool's encoder
// writes each array as one KTX2 file with its mip levels.
import { spawnSync } from 'node:child_process';
import { decodeKtx2, loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { decodeImage } from '../../../packages/cli/src/assets/images.js';

export type Basis = Awaited<ReturnType<typeof loadEncoder>>;

/**
 * A layer's red, green and blue, and its alpha if it has one. Each is a map file, the plane that it
 * takes from it, and the two values from 0 to 1 of that plane that become 0 and 1, if it stretches.
 */
export type Channels = readonly (readonly [
	file: string,
	plane: 'r' | 'g' | 'b',
	levels?: readonly [number, number],
])[];

/** How an array encodes: color or data in ETC1S, which is small, or data in UASTC, which is exact. */
export interface Codec {
	readonly format: 'etc1s' | 'uastc';
	readonly srgb: boolean;
	/** ETC1S's quality from 1 to 255, or how far UASTC may stray from its best blocks to pack well. */
	readonly quality: number;
	/** True makes one flat texture of the only image, not an array. */
	readonly flat?: boolean;
}

/** ETC1S's effort, near the best, since the arrays are few. */
const ETC1S_EFFORT = 3;

/** A PNG image of the channels, `width` texels wide and `height` high, or square. */
export function packLayer(channels: Channels, width: number, height = width): Uint8Array {
	const inputs = channels.flatMap(([file]) => ['-i', file]);
	const planes = channels.map(([, plane, levels], k) => {
		// The stretch works on the map's own depth, so a shallow height keeps its fine steps.
		const share = levels && `(val/maxval-${levels[0]})/${levels[1] - levels[0]}`;
		const stretch = share
			? `format=gbrp16,lutrgb='${['r', 'g', 'b'].map((c) => `${c}=clip(${share},0,1)*maxval`).join(':')}',`
			: '';
		return `[${k}:v]scale=${width}:${height}:flags=area,setsar=1,${stretch}format=gbrp,extractplanes=${plane},format=gray[c${k}]`;
	});
	// The merge takes its planes in the order green, blue, red, alpha.
	const merge =
		channels.length > 3
			? '[c1][c2][c0][c3]mergeplanes=0x00102030:gbrap,format=rgba'
			: '[c1][c2][c0]mergeplanes=0x001020:gbrp,format=rgb24';
	const run = spawnSync(
		'ffmpeg',
		['-v', 'error', ...inputs, '-filter_complex', [...planes, merge].join(';')].concat([
			'-frames:v',
			'1',
			'-c:v',
			'png',
			'-f',
			'image2pipe',
			'-',
		]),
		{ maxBuffer: 2 ** 27 },
	);
	if (run.status !== 0) throw new Error(`ffmpeg could not pack ${channels[0]?.[0]}: ${run.stderr}`);
	return new Uint8Array(run.stdout);
}

/** The type of an image file, which a JPEG's first byte tells from a PNG's. */
const typeOf = (image: Uint8Array): string => (image[0] === 0xff ? 'image/jpeg' : 'image/png');

/** One KTX2 file whose layers are the images, PNG or JPEG, with every mip level. */
export function encodeLayers(
	basis: Basis,
	images: readonly Uint8Array[],
	{ format, srgb, quality, flat }: Codec,
): Uint8Array {
	const encoder = new basis.BasisEncoder();
	try {
		encoder.setCreateKTX2File(true);
		encoder.setDebug(false);
		const { cBASISTexType2D, cBASISTexType2DArray } = basis.basis_texture_type;
		encoder.setTexType((flat ? cBASISTexType2D : cBASISTexType2DArray).value);
		if (format === 'etc1s') {
			encoder.setFormatMode(basis.basis_tex_format.cETC1S.value);
			encoder.setQualityLevel(quality);
			encoder.setETC1SCompressionLevel(ETC1S_EFFORT);
		} else {
			encoder.setFormatMode(basis.basis_tex_format.cUASTC_LDR_4x4.value);
			encoder.setPackUASTCFlags(basis.cPackUASTCLevelDefault);
			encoder.setRDOUASTC(true);
			encoder.setRDOUASTCQualityScalar(quality);
			encoder.setKTX2UASTCSupercompression(true);
		}
		encoder.setSRGBOptions(srgb);
		encoder.setMipGen(true);
		encoder.setCheckForAlpha(true);
		let texels = 0;
		images.forEach((image, layer) => {
			const { data, width, height } = decodeImage(image, typeOf(image));
			texels += width * height;
			encoder.setSliceSourceImage(layer, data, width, height, basis.ldr_image_type.cRGBA32.value);
		});
		// Room for each layer at twice a byte a texel, which holds its levels, and for the header.
		const out = new Uint8Array(texels * 2 + 2 ** 16);
		const length = encoder.encode(out);
		if (!length) throw new Error('the encoder wrote no file');
		return out.slice(0, length);
	} finally {
		encoder.delete();
	}
}

/**
 * How far a lean normal map may stray from its best blocks. A wood's grain then turns by about a
 * degree, and the file packs to a little over half the size.
 */
const LEAN_NORMAL = 3;

/** A normal map's KTX2 file encoded again from its top level, with blocks that pack well. */
export async function leanNormal(ktx2: Uint8Array): Promise<Uint8Array> {
	const basis: Basis = await loadEncoder();
	const { data, width, height } = await decodeKtx2(ktx2);
	const encoder = new basis.BasisEncoder();
	try {
		encoder.setCreateKTX2File(true);
		encoder.setDebug(false);
		encoder.setFormatMode(basis.basis_tex_format.cUASTC_LDR_4x4.value);
		encoder.setPackUASTCFlags(basis.cPackUASTCLevelDefault);
		encoder.setRDOUASTC(true);
		encoder.setRDOUASTCQualityScalar(LEAN_NORMAL);
		encoder.setKTX2UASTCSupercompression(true);
		encoder.setNormalMapPreset();
		encoder.setRenormalize(true);
		encoder.setMipRenormalize(true);
		encoder.setMipGen(true);
		encoder.setSliceSourceImage(0, data, width, height, basis.ldr_image_type.cRGBA32.value);
		const out = new Uint8Array(width * height * 2 + 2 ** 16);
		const length = encoder.encode(out);
		if (!length) throw new Error('the encoder wrote no normal map');
		// A file that is already lean stays as it is.
		return length < ktx2.length ? out.slice(0, length) : ktx2;
	} finally {
		encoder.delete();
	}
}
