// Builds the KTX2 encoder that the asset tool ships in packages/cli/vendor/basis, from Basis
// Universal's source at the same pinned release as the engine's transcoder, with the pinned
// Emscripten SDK of tools/lib/emsdk.ts. Run it with
// `bun tools/build-basis-encoder.ts`.
//
// The official build refuses a source image above twelve million texels, which keeps a
// 4096-pixel square out: it is 16,777,216 texels. A scene of scanned materials at physical scale
// needs that size. This build raises the cap for the formats that the tool encodes, ETC1S and
// UASTC LDR. Every other setting matches the official build in webgl/encoder/CMakeLists.txt, so
// every texture under the old cap encodes to the same bytes. The script checks that against the
// official build that the source archive ships before it copies this one into the package.
//
// The sources download into target/basis-encoder, which git ignores, and the SDK into
// target/emsdk; nothing installs outside them.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { emscripten, unpack } from './lib/emsdk.ts';
import { refuseInQuietWindow } from './lib/quiet-window.ts';

const ROOT = join(import.meta.dirname, '..');
const WORK = join(ROOT, 'target/basis-encoder');
const VENDOR = join(ROOT, 'packages/cli/vendor/basis');

/** Basis Universal v2.50 (tag v2_50, commit 9bebe16), and the SHA-256 of its source archive. */
const BASIS = {
	folder: 'basis_universal-2_50',
	url: 'https://github.com/BinomialLLC/basis_universal/archive/refs/tags/v2_50.tar.gz',
	sha256: '216e49e1f4213d4bfa4afaa07527e16bac28533dddd444197d3aa19230ac130c',
};

/** The official build's definitions, from webgl/encoder/CMakeLists.txt. */
const DEFINITIONS = [
	'NDEBUG',
	'BASISD_SUPPORT_UASTC=1',
	'BASISD_SUPPORT_BC7=1',
	'BASISD_SUPPORT_ATC=0',
	'BASISD_SUPPORT_ASTC_HIGHER_OPAQUE_QUALITY=0',
	'BASISD_SUPPORT_PVRTC2=0',
	'BASISD_SUPPORT_FXT1=0',
	'BASISD_SUPPORT_ETC2_EAC_RG11=0',
	'BASISU_SUPPORT_ENCODING=1',
	'BASISU_SUPPORT_SSE=0',
	'BASISD_SUPPORT_XUASTC=1',
	'BASISD_SUPPORT_KTX2_ZSTD=1',
	'BASISU_SUPPORT_ASTCENC=0',
].map((definition) => `-D${definition}`);

/** The official build's link flags, from the same CMake file. */
const LINK_FLAGS = [
	'--bind',
	'-sALLOW_MEMORY_GROWTH=1',
	'-O3',
	'-sASSERTIONS=0',
	'-sMODULARIZE=1',
	'-sEXPORT_NAME=BASIS',
	'-sINITIAL_MEMORY=134217728',
	'-sSTACK_SIZE=2097152',
	"-sEXPORTED_RUNTIME_METHODS=['HEAP8']",
];

/** The C and C++ files of the encoder, from the official build's source list. */
const SOURCES: readonly (readonly [string, string])[] = [
	['webgl/transcoder/basis_wrappers.cpp', '-std=c++17'],
	['transcoder/basisu_transcoder.cpp', '-std=c++17'],
	['encoder/basisu_backend.cpp', '-std=c++17'],
	['encoder/basisu_basis_file.cpp', '-std=c++17'],
	['encoder/basisu_comp.cpp', '-std=c++17'],
	['encoder/basisu_enc.cpp', '-std=c++17'],
	['encoder/basisu_etc.cpp', '-std=c++17'],
	['encoder/basisu_frontend.cpp', '-std=c++17'],
	['encoder/basisu_gpu_texture.cpp', '-std=c++17'],
	['encoder/basisu_pvrtc1_4.cpp', '-std=c++17'],
	['encoder/basisu_resampler.cpp', '-std=c++17'],
	['encoder/basisu_resample_filters.cpp', '-std=c++17'],
	['encoder/basisu_ssim.cpp', '-std=c++17'],
	['encoder/basisu_uastc_enc.cpp', '-std=c++17'],
	['encoder/basisu_bc7e_scalar.cpp', '-std=c++17'],
	['encoder/basisu_dds_export.cpp', '-std=c++17'],
	['encoder/basisu_bc7enc.cpp', '-std=c++17'],
	['encoder/basisu_kernels_sse.cpp', '-std=c++17'],
	['encoder/basisu_opencl.cpp', '-std=c++17'],
	['encoder/pvpngreader.cpp', '-std=c++17'],
	['encoder/jpgd.cpp', '-std=c++17'],
	['encoder/3rdparty/android_astc_decomp.cpp', '-std=c++17'],
	['encoder/basisu_uastc_hdr_4x4_enc.cpp', '-std=c++17'],
	['encoder/basisu_astc_hdr_6x6_enc.cpp', '-std=c++17'],
	['encoder/basisu_astc_hdr_common.cpp', '-std=c++17'],
	['encoder/basisu_astc_ldr_common.cpp', '-std=c++17'],
	['encoder/basisu_astc_ldr_encode.cpp', '-std=c++17'],
	['encoder/basisu_astc_ldr_fencode.cpp', '-std=c++17'],
	['encoder/basisu_tinyexr.cpp', '-std=c++17'],
	['encoder/basisu_xbc7_encode.cpp', '-std=c++17'],
	['zstd/zstd.c', ''],
];

/** The source texels that a simple compressor may take: a 4096-square with room for more. */
const SOURCE_TEXELS = 1024 * 1024 * 32;

/**
 * Raises the cap that the wrapper puts on a source image for the simpler compressors, which is
 * the one that ETC1S and UASTC LDR encoding reads. The wrapper states it once for its 32-bit
 * branch and once for its 64-bit branch, so both rise together.
 */
function raiseSourceTexelCap(source: string): void {
	const file = join(source, 'webgl/transcoder/basis_wrappers.cpp');
	const text = readFileSync(file, 'utf8');
	const line = /#define BASISU_ENCODER_MAX_SOURCE_IMAGE_PIXELS_HIGHER_LIMIT \(1024\*1024\*\d+\)/g;
	if (!line.test(text))
		throw new Error(`${file}: the source texel cap that this script raises is gone`);
	line.lastIndex = 0;
	const raised = text.replace(
		line,
		`#define BASISU_ENCODER_MAX_SOURCE_IMAGE_PIXELS_HIGHER_LIMIT (1024*1024*${SOURCE_TEXELS / (1024 * 1024)})`,
	);
	writeFileSync(file, raised);
}

/** A picture with gradients and fine bands, which exercise every step of the encoder. */
function picture(side: number): Uint8Array {
	const texels = new Uint8Array(side * side * 4);
	for (let y = 0; y < side; y++)
		for (let x = 0; x < side; x++) {
			const at = (y * side + x) * 4;
			texels[at] = Math.floor((x * 255) / side);
			texels[at + 1] = Math.floor((y * 255) / side);
			texels[at + 2] = (x * 7 + y * 13) & 255;
			texels[at + 3] = 255;
		}
	return texels;
}

/** The KTX2 levels that a file holds, read from its header. */
function levelCount(ktx2: Uint8Array): number {
	return new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength).getUint32(40, true);
}

/**
 * Encodes a picture with one build of the encoder, as the asset tool configures it: ETC1S colour
 * at the default quality, or UASTC normal data with Zstandard supercompression, and every mip
 * level. Returns the file's bytes.
 */
async function encodeWith(
	glue: string,
	wasm: string,
	side: number,
	codec: 'etc1s' | 'uastc',
): Promise<Uint8Array> {
	const require = createRequire(import.meta.url);
	const start = require(glue);
	const basis = await start({
		wasmBinary: readFileSync(wasm),
		print: () => {},
		printErr: () => {},
	});
	basis.initializeBasis();
	const encoder = new basis.BasisEncoder();
	try {
		encoder.setCreateKTX2File(true);
		encoder.setDebug(false);
		if (codec === 'uastc') {
			encoder.setFormatMode(basis.basis_tex_format.cUASTC_LDR_4x4.value);
			encoder.setPackUASTCFlags(basis.cPackUASTCLevelDefault);
			encoder.setKTX2UASTCSupercompression(true);
			encoder.setNormalMapPreset();
			encoder.setRenormalize(true);
			encoder.setMipRenormalize(true);
		} else {
			encoder.setFormatMode(basis.basis_tex_format.cETC1S.value);
			encoder.setQualityLevel(128);
			encoder.setETC1SCompressionLevel(2);
			encoder.setSRGBOptions(true);
		}
		encoder.setMipGen(true);
		encoder.setCheckForAlpha(true);
		const texels = picture(side);
		encoder.setSliceSourceImage(0, texels, side, side, basis.ldr_image_type.cRGBA32.value);
		// Mip levels add a third to the top level, and a UASTC block takes 16 bytes for 16 texels.
		const out = new Uint8Array(Math.ceil(side * side * 2) + 65536);
		const length = encoder.encode(out);
		if (!length) throw new Error(`the ${codec} encode of ${side} x ${side} failed`);
		return out.slice(0, length);
	} finally {
		encoder.delete();
	}
}

/** The SHA-256 of some bytes. */
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function main(): Promise<void> {
	refuseInQuietWindow('The KTX2 encoder build');
	const emcc = await emscripten();
	await unpack(WORK, 'basis', BASIS);

	const source = join(WORK, BASIS.folder);
	raiseSourceTexelCap(source);
	const out = join(WORK, 'out');
	mkdirSync(out, { recursive: true });
	const compile = ['-O3', '-fno-strict-aliasing', ...DEFINITIONS, `-I${source}/transcoder`];
	const objects: string[] = [];
	for (const [file, std] of SOURCES) {
		const object = join(out, `${file.split('/').at(-1)}.o`);
		const flags = [...compile, std].filter(Boolean).join(' ');
		emcc(`emcc -c ${flags} "${join(source, file)}" -o "${object}"`, out);
		objects.push(`"${object}"`);
	}
	emcc(
		`emcc ${objects.join(' ')} ${LINK_FLAGS.map((flag) => `"${flag}"`).join(' ')} -o basis_encoder.js`,
		out,
	);
	const built = {
		glue: join(out, 'basis_encoder.js'),
		wasm: join(out, 'basis_encoder.wasm'),
	};

	// Every texture under the official cap must encode to the same bytes, so existing scenes keep
	// their files: compare this build with the official one that the archive ships.
	const official = join(source, 'webgl/encoder/build');
	for (const [side, codec] of [
		[512, 'etc1s'],
		[2048, 'etc1s'],
		[512, 'uastc'],
		[2048, 'uastc'],
	] as const) {
		const [made, reference] = await Promise.all([
			encodeWith(built.glue, built.wasm, side, codec),
			encodeWith(
				join(official, 'basis_encoder.js'),
				join(official, 'basis_encoder.wasm'),
				side,
				codec,
			),
		]);
		if (hash(made) !== hash(reference))
			throw new Error(`${codec} at ${side} x ${side}: the two builds write different bytes`);
		console.log(`${codec} at ${side} x ${side}: ${made.byteLength} bytes, SHA-256 ${hash(made)}`);
	}

	// A 4096-pixel square must encode with the whole mip chain.
	const large = await encodeWith(built.glue, built.wasm, 4096, 'etc1s');
	const levels = levelCount(large);
	if (levels !== 13)
		throw new Error(`4096 x 4096 encoded ${levels} mip levels, not the 13 that the size needs`);
	console.log(`4096 x 4096: ${large.byteLength} bytes, ${levels} mip levels`);

	// The compiler marks its output executable, which a vendored file must not be.
	for (const file of ['basis_encoder.js', 'basis_encoder.wasm']) {
		copyFileSync(join(out, file), join(VENDOR, file));
		chmodSync(join(VENDOR, file), 0o644);
	}
	console.log(`wrote ${VENDOR}`);
}

await main();
