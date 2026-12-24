// Packs four scanned surfaces from ambientCG into the two texture arrays that the Creek scene's
// ground, stones, cliff and moss share: soft moss, leaf litter on soil, mossy layered rock and
// gravel, in that order. The first array holds each surface's color, with its height in alpha. The
// second holds the normal's two leading parts, the roughness and the occlusion. A shader then reads
// a whole surface with two samples, and blends two surfaces by their heights.
//
// Run: bun tools/samples/surfaces/creek-ground.ts <folder of the ambientCG sets> <output folder>
//
// It needs ffmpeg, which reads the maps. The asset tool's encoder writes each array as one
// KTX2 file with its mip levels: the colors in ETC1S, which is small, and the normals in UASTC, which
// keeps their detail.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEncoder } from '../../../packages/cli/src/assets/encoder.js';
import { decodeImage } from '../../../packages/cli/src/assets/images.js';

type Basis = Awaited<ReturnType<typeof loadEncoder>>;

/** The surfaces, in the order of the arrays' layers. */
const SURFACES = ['Moss002', 'Ground023', 'Rock030', 'Gravel041'] as const;

/** A layer's four channels, each a map and the ffmpeg plane that it takes from that map. */
type Channels = readonly (readonly [map: string, plane: 'r' | 'g' | 'b'])[];

const COLOR: Channels = [
	['Color', 'r'],
	['Color', 'g'],
	['Color', 'b'],
	['Displacement', 'r'],
];
const DETAIL: Channels = [
	['NormalGL', 'r'],
	['NormalGL', 'g'],
	['Roughness', 'r'],
	['AmbientOcclusion', 'r'],
];

/** A PNG image of the four channels, each from a map of the set. */
function packed(folder: string, set: string, channels: Channels): Uint8Array {
	const inputs = channels.flatMap(([map]) => ['-i', join(folder, set, `${set}_1K-JPG_${map}.jpg`)]);
	const planes = channels.map(
		([, plane], k) => `[${k}:v]format=gbrp,extractplanes=${plane},format=gray[c${k}]`,
	);
	// The merge takes its planes in the order green, blue, red, alpha.
	const merge = '[c1][c2][c0][c3]mergeplanes=0x00102030:gbrap,format=rgba';
	const run = spawnSync(
		'ffmpeg',
		['-v', 'error', ...inputs, '-filter_complex', [...planes, merge].join(';')].concat(
			'-frames:v',
			'1',
			'-c:v',
			'png',
			'-f',
			'image2pipe',
			'-',
		),
		{ maxBuffer: 2 ** 26 },
	);
	if (run.status !== 0) throw new Error(`ffmpeg could not pack ${set}: ${run.stderr}`);
	return new Uint8Array(run.stdout);
}

/** How a texture array encodes: color in ETC1S, or data in UASTC. */
type Codec = 'color' | 'data';

/** ETC1S's quality, from 1 to 255, and its effort: near the best, since the array is small. */
const ETC1S = { quality: 230, effort: 3 } as const;
/** How far UASTC may stray from its best blocks to pack well: the encoder's default. */
const RDO = 1;

/** One KTX2 file whose layers are the images, with every mip level. */
function encodeLayers(basis: Basis, images: readonly Uint8Array[], codec: Codec): Uint8Array {
	const encoder = new basis.BasisEncoder();
	try {
		encoder.setCreateKTX2File(true);
		encoder.setDebug(false);
		encoder.setTexType(basis.basis_texture_type.cBASISTexType2DArray.value);
		if (codec === 'color') {
			encoder.setFormatMode(basis.basis_tex_format.cETC1S.value);
			encoder.setQualityLevel(ETC1S.quality);
			encoder.setETC1SCompressionLevel(ETC1S.effort);
		} else {
			encoder.setFormatMode(basis.basis_tex_format.cUASTC_LDR_4x4.value);
			encoder.setPackUASTCFlags(basis.cPackUASTCLevelDefault);
			encoder.setRDOUASTC(true);
			encoder.setRDOUASTCQualityScalar(RDO);
			encoder.setKTX2UASTCSupercompression(true);
		}
		encoder.setSRGBOptions(codec === 'color');
		encoder.setMipGen(true);
		encoder.setCheckForAlpha(true);
		images.forEach((image, layer) => {
			const { data, width, height } = decodeImage(image, 'image/png');
			encoder.setSliceSourceImage(layer, data, width, height, basis.ldr_image_type.cRGBA32.value);
		});
		// Room for each layer at twice a byte a texel, which holds its levels, and for the header.
		const out = new Uint8Array(images.length * 2 ** 21 + 2 ** 16);
		const length = encoder.encode(out);
		if (!length) throw new Error('the encoder wrote no file');
		return out.slice(0, length);
	} finally {
		encoder.delete();
	}
}

if (import.meta.main) {
	const [from, to] = process.argv.slice(2);
	if (!from || !to) throw new Error('give the folder of the ambientCG sets and the output folder');
	mkdirSync(to, { recursive: true });
	const basis: Basis = await loadEncoder();
	for (const [name, channels, codec] of [
		['ground-color', COLOR, 'color'],
		['ground-detail', DETAIL, 'data'],
	] as const) {
		const images = SURFACES.map((set) => packed(from, set, channels));
		const file = encodeLayers(basis, images, codec);
		writeFileSync(join(to, `${name}.ktx2`), file);
		console.log(`${name}.ktx2: ${(file.length / 1e6).toFixed(2)} MB`);
	}
}
