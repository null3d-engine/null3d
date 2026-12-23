// Packs scanned surfaces into the texture arrays that a scene's surfaces share, one layer for each
// surface. A shader then draws any of them with one material's textures, so the draws of a whole town
// share their textures.
//
// It needs ffmpeg, which reads the maps, sizes them and joins their planes. The asset tool's encoder
// writes each array as one KTX2 file with its mip levels.
import { spawnSync } from 'node:child_process';
import type { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { decodeImage } from '../../../packages/cli/src/assets/images.js';

export type Basis = Awaited<ReturnType<typeof loadEncoder>>;

/** A layer's red, green, blue and alpha, each a map file and the plane that it takes from it. */
export type Channels = readonly (readonly [file: string, plane: 'r' | 'g' | 'b'])[];

/** How an array encodes: color or data in ETC1S, which is small, or data in UASTC, which is exact. */
export interface Codec {
	readonly format: 'etc1s' | 'uastc';
	readonly srgb: boolean;
	/** ETC1S's quality from 1 to 255, or how far UASTC may stray from its best blocks to pack well. */
	readonly quality: number;
}

/** ETC1S's effort, near the best, since the arrays are few. */
const ETC1S_EFFORT = 3;

/** A PNG image of the four channels, `size` texels square. */
export function packLayer(channels: Channels, size: number): Uint8Array {
	const inputs = channels.flatMap(([file]) => ['-i', file]);
	const planes = channels.map(
		([, plane], k) =>
			`[${k}:v]scale=${size}:${size}:flags=area,setsar=1,format=gbrp,extractplanes=${plane},format=gray[c${k}]`,
	);
	// The merge takes its planes in the order green, blue, red, alpha.
	const merge = '[c1][c2][c0][c3]mergeplanes=0x00102030:gbrap,format=rgba';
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

/** One KTX2 file whose layers are the images, with every mip level. */
export function encodeLayers(
	basis: Basis,
	images: readonly Uint8Array[],
	{ format, srgb, quality }: Codec,
): Uint8Array {
	const encoder = new basis.BasisEncoder();
	try {
		encoder.setCreateKTX2File(true);
		encoder.setDebug(false);
		encoder.setTexType(basis.basis_texture_type.cBASISTexType2DArray.value);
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
			const { data, width, height } = decodeImage(image, 'image/png');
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
