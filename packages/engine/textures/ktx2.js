// The rules of KTX2 files that the engine and the asset tool share: what the engine reads from a
// file's header, which files it refuses, and the GPU format that a file's data becomes on a device.
// The engine's KTX2 loader and its transcoder's task read files with this code, and the asset
// tool's `assets budget` reads it to count a scene's texture memory on each GPU path, so the two
// never disagree about a file. It sits apart from the byte counts (memory.js), which the engine's
// start carries, so that only the KTX2 loader, which loads with the first KTX2 file, carries this.

import { BLOCK } from './memory.js';

/** The identifier that starts every KTX2 file. */
const IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

/** The header and index before the level index, in bytes. */
const HEADER_BYTES = 80;

/** One level's entry in the level index: three 64-bit numbers. */
const LEVEL_BYTES = 24;

/**
 * The most bytes that one 4 x 4 block of a file's own data takes. Every codec the engine loads
 * stores its texels in whole blocks, and the largest of those blocks is UASTC's sixteen bytes, so
 * no legitimate file declares one level of a texture to decompress past this.
 */
const RAW_BLOCK_BYTES = 16;

/**
 * The most bytes that one byte of Zstandard data may decompress to. A block of that format gives at
 * most 128 KiB, and its smallest form takes four bytes.
 */
const ZSTANDARD_EXPANSION = (128 * 1024) / 4;

// Numbers of the KTX2 specification and the Khronos data format descriptor.
const SUPERCOMPRESSION_NONE = 0;
const SUPERCOMPRESSION_BASIS_LZ = 1;
const SUPERCOMPRESSION_ZSTANDARD = 2;
const MODEL_ETC1S = 163;
const MODEL_UASTC = 166;
const MODEL_UASTC_HDR = 167;
const VK_FORMAT_ASTC_4X4_SFLOAT = 1000066000;
const TRANSFER_SRGB = 2;
const ETC1S_CHANNEL_AAA = 15;
const UASTC_CHANNEL_RGBA = 3;
const UASTC_CHANNEL_RRRG = 5;
/** The basic descriptor block's header, before its samples, and each sample's bytes. */
const DESCRIPTOR_BYTES = 24;
const SAMPLE_BYTES = 16;

/** A KTX2 file that the engine cannot load, with the reason in words. */
export class Ktx2Refusal extends Error {}

/** @param {string} reason @returns {never} */
function refuse(reason) {
	throw new Ktx2Refusal(reason);
}

/**
 * Bytes in whole MiB, as the limits and the readers of files write them in a refusal.
 *
 * @param {number} bytes
 */
function mib(bytes) {
	return `${Math.ceil(bytes / 2 ** 20)} MiB`;
}

/**
 * Reads a KTX2 file's header and level index, and throws a `Ktx2Refusal` for a file that the engine
 * does not load: one without ETC1S, UASTC or UASTC HDR data, a cube map or a 3D texture, or one
 * whose level index asks for more than its texels hold, or for more than `itemBytes`, the most
 * bytes that one texture may hold, or whose UASTC data is too short for its size or for the length
 * that it claims.
 *
 * @param {Uint8Array} file
 * @param {number} itemBytes
 * @returns {import('./ktx2').Ktx2Header}
 */
export function readKtx2Header(file, itemBytes) {
	if (file.length < HEADER_BYTES || IDENTIFIER.some((byte, k) => file[k] !== byte))
		refuse('the file does not start with a KTX2 header');
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	const word = (/** @type {number} */ at) => view.getUint32(at, true);
	const [vkFormat, width, height, depth] = [word(12), word(20), word(24), word(28)];
	const [layers, faces, levels, supercompression] = [word(32), word(36), word(40), word(44)];
	const [dfd, dfdBytes] = [word(48), word(52)];
	if (dfd + dfdBytes > file.length || dfdBytes < 4 + DESCRIPTOR_BYTES + SAMPLE_BYTES)
		refuse('its data format descriptor is cut short');
	const model = file[dfd + 12];
	// UASTC HDR blocks are ASTC HDR blocks, so Basis Universal names that format for them.
	if (vkFormat !== 0 && !(model === MODEL_UASTC_HDR && vkFormat === VK_FORMAT_ASTC_4X4_SFLOAT))
		refuse(
			`it holds texels in Vulkan format ${vkFormat}, and the engine loads KTX2 files of Basis Universal data, in ETC1S, UASTC or UASTC HDR`,
		);
	if (depth > 0) refuse('it holds a 3D texture');
	if (faces !== 1) refuse('it holds a cube map');
	if (width === 0 || height === 0) refuse('it has no texels');
	const blockBytes = word(dfd + 8) >>> 16;
	const samples = Math.floor((blockBytes - DESCRIPTOR_BYTES) / SAMPLE_BYTES);
	const channel = (/** @type {number} */ sample) =>
		(file[dfd + 4 + DESCRIPTOR_BYTES + sample * 16 + 3] ?? 0) & 15;
	/** @type {import('./ktx2').Ktx2Codec} */
	let codec;
	/** @type {boolean} */
	let alpha;
	if (model === MODEL_ETC1S) {
		if (supercompression !== SUPERCOMPRESSION_BASIS_LZ) refuse('its ETC1S data is not in BasisLZ');
		codec = 'etc1s';
		alpha = samples > 1 && channel(1) === ETC1S_CHANNEL_AAA;
	} else if (model === MODEL_UASTC || model === MODEL_UASTC_HDR) {
		const hdr = model === MODEL_UASTC_HDR;
		if (
			supercompression !== SUPERCOMPRESSION_NONE &&
			supercompression !== SUPERCOMPRESSION_ZSTANDARD
		)
			refuse(`its UASTC${hdr ? ' HDR' : ''} data has supercompression scheme ${supercompression}`);
		codec = hdr ? 'uastc-hdr' : 'uastc';
		// The formats that HDR data becomes hold no alpha.
		alpha = !hdr && (channel(0) === UASTC_CHANNEL_RGBA || channel(0) === UASTC_CHANNEL_RRRG);
	} else
		refuse(
			`it holds data of color model ${model}, and the engine loads ETC1S, UASTC and UASTC HDR data`,
		);
	if (levels < 1) refuse('it holds no mip levels');
	if (levels * LEVEL_BYTES + HEADER_BYTES > file.length) refuse('its level index is cut short');
	// A level's entry gives where its data starts, how many bytes it takes, and how many bytes it
	// holds once decompressed. The transcoder allocates that last number before it decompresses
	// anything, so it is the count that turns a small file into a large allocation.
	for (let level = 0; level < levels; level++) {
		const at = HEADER_BYTES + level * LEVEL_BYTES;
		const [offset, length, uncompressed] = [word(at), word(at + 8), word(at + 16)];
		if (word(at + 4) !== 0 || word(at + 12) !== 0 || word(at + 20) !== 0)
			refuse(
				`its level ${level} holds more than 4 GiB of data or texels, more than any texture the engine loads`,
			);
		if (offset < HEADER_BYTES || length === 0 || offset + length > file.length)
			refuse(`its level ${level}'s data lies outside the file`);
		const texels = Math.min(rawTexelBytes(width, height, level, Math.max(1, layers)), itemBytes);
		if (uncompressed > texels)
			refuse(
				`its level ${level} says it decompresses to ${mib(uncompressed)}, more than the ${mib(texels)} that its texels hold`,
			);
		// UASTC blocks all take the same bytes, so a level with fewer bytes than its texels take is
		// broken. Zstandard data gives its bytes once decompressed, and plain data is those bytes.
		const held = supercompression === SUPERCOMPRESSION_ZSTANDARD ? uncompressed : length;
		if (codec !== 'etc1s' && held > 0 && held < texels)
			refuse(`its level ${level} holds ${held} bytes of texels, and its size needs ${texels}`);
		if (codec === 'etc1s' && uncompressed !== 0)
			refuse(`its level ${level} gives an uncompressed length, and BasisLZ data holds none`);
		if (supercompression === SUPERCOMPRESSION_ZSTANDARD && uncompressed === 0)
			refuse(`its level ${level} holds no uncompressed length, which Zstandard data must give`);
		if (
			supercompression === SUPERCOMPRESSION_ZSTANDARD &&
			uncompressed > length * ZSTANDARD_EXPANSION
		)
			refuse(
				`its level ${level} says it decompresses to ${mib(uncompressed)}, more than its ${length} bytes of Zstandard data can give`,
			);
	}
	return {
		width,
		height,
		layers: Math.max(1, layers),
		levels: Math.max(1, levels),
		codec,
		alpha,
		// HDR values are linear, whatever transfer function the file names.
		colorSpace: codec !== 'uastc-hdr' && file[dfd + 14] === TRANSFER_SRGB ? 'srgb' : 'linear',
	};
}

/**
 * The bytes that one level of `layers` layers holds as the file's own data, which is the most that
 * a legitimate file declares that level decompresses to.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} level
 * @param {number} layers
 */
function rawTexelBytes(width, height, level, layers) {
	const w = Math.max(1, width >> level);
	const h = Math.max(1, height >> level);
	return Math.ceil(w / BLOCK) * Math.ceil(h / BLOCK) * RAW_BLOCK_BYTES * layers;
}

/**
 * The format that a KTX2 file's data becomes on a device with the compressed `families`. UASTC
 * keeps the most detail in ASTC, then BC7, then ETC2. ETC1S data is ETC1, so it becomes ETC2 first,
 * at half the memory without alpha, then BC7 and ASTC. A device without these, or a texture whose
 * size is not a whole number of blocks, gets RGBA8. UASTC HDR data becomes BC6H on a device with
 * BC, and shared-exponent floats elsewhere, which every path filters: WebGPU and WebGL2 have no
 * ASTC HDR.
 *
 * On WebGL2, a device with BC takes BC7 first for both codecs. Desktop GPUs have BC, and some
 * desktop drivers (Mesa on Linux) offer ETC2 and ASTC on GPUs that lack them, then decode such
 * textures in software on the page's thread. The choice reads the device's formats alone, never
 * its GPU's name, which some browsers hide. WebGPU offers each family only where the GPU has it.
 *
 * @param {import('./ktx2').FormatFamilies} families
 * @param {import('./ktx2').Ktx2Data} data
 * @param {boolean} [webgl2]
 * @returns {import('./ktx2').Ktx2Format}
 */
export function ktx2Format(families, { codec, alpha, width, height }, webgl2 = false) {
	const blocks = width % BLOCK === 0 && height % BLOCK === 0;
	if (codec === 'uastc-hdr') return blocks && families.bc ? 'bc6h-rgb-ufloat' : 'rgb9e5ufloat';
	if (!blocks) return 'rgba8unorm';
	if (webgl2 && families.bc) return 'bc7-rgba-unorm';
	const etc2 = alpha ? 'etc2-rgba8unorm' : 'etc2-rgb8unorm';
	if (codec === 'uastc') {
		if (families.astc) return 'astc-4x4-unorm';
		if (families.bc) return 'bc7-rgba-unorm';
		if (families.etc2) return etc2;
	} else {
		if (families.etc2) return etc2;
		if (families.bc) return 'bc7-rgba-unorm';
		if (families.astc) return 'astc-4x4-unorm';
	}
	return 'rgba8unorm';
}
