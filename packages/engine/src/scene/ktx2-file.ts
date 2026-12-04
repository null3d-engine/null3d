// A KTX2 file's own bytes: what it holds, and the sizes the engine allows it to ask for. Both
// readers of such a file take their answer from here, so they always agree on what the engine
// loads: the loader (scene/ktx2.ts), which runs on the sketch thread and picks the format that the
// device samples best, and the transcoder's task (scene/ktx2-transcode.ts), which runs in a job
// worker and must not trust the bytes that another thread sent it.
//
// The module imports the shared limits and the rules of KTX2 files and texture bytes that the
// asset tool shares (textures/ktx2.js and textures/memory.js), and nothing else, so a worker's
// bundle and a loader that loads on first use can each hold their own copy, as `file-limits.ts`
// does.
//
// The environment map reader (scene/environment-file.ts) reads the other KTX2 dialect, the cube
// maps that the asset tool writes, and keeps its own reading of the file header and its own copy of
// the identifier on purpose. The two read different files with different limits, and one module
// that both imported would leave the KTX2 feature's own files to become a file that every page
// downloads at its start. They are two readers, not one reader written twice.
//
// The engine reads a KTX2 header and the level index that follows it, and nothing else: the texel
// data goes to the transcoder. Every count of those two structures is checked here before anything
// allocates, because the transcoder allocates from them: a hostile file of a few hundred bytes
// otherwise asks for gigabytes of its heap, which the worker then holds for its life.

import type { Ktx2Header } from '../../textures/ktx2.js';
import { Ktx2Refusal, readKtx2Header as readHeader } from '../../textures/ktx2.js';
import { fullChain, textureBytes } from '../../textures/memory.js';
import { FILE_LIMITS, type FileLimits } from './file-limits';
import type { CompressedTextureFormat } from './textures';

export type { Ktx2Codec, Ktx2Header } from '../../textures/ktx2.js';

/** A format that the transcoder writes: its name in the transcoder, and the texture's format. */
export interface Ktx2Target {
	transcoder:
		| 'cTFASTC_4x4_RGBA'
		| 'cTFBC6H'
		| 'cTFBC7_RGBA'
		| 'cTFETC1_RGB'
		| 'cTFETC2_RGBA'
		| 'cTFRGBA32'
		| 'cTFRGB_9E5';
	format: 'rgba8unorm' | 'rgb9e5ufloat' | CompressedTextureFormat;
}

/** Every format the engine asks the transcoder for, which `ktx2Target` chooses between. */
export const ASTC: Ktx2Target = { transcoder: 'cTFASTC_4x4_RGBA', format: 'astc-4x4-unorm' };
export const BC7: Ktx2Target = { transcoder: 'cTFBC7_RGBA', format: 'bc7-rgba-unorm' };
/** ETC1 blocks are ETC2 blocks, so ETC1S data without alpha becomes ETC2 at no loss. */
export const ETC2_RGB: Ktx2Target = { transcoder: 'cTFETC1_RGB', format: 'etc2-rgb8unorm' };
export const ETC2_RGBA: Ktx2Target = { transcoder: 'cTFETC2_RGBA', format: 'etc2-rgba8unorm' };
export const RGBA8: Ktx2Target = { transcoder: 'cTFRGBA32', format: 'rgba8unorm' };
export const BC6H: Ktx2Target = { transcoder: 'cTFBC6H', format: 'bc6h-rgb-ufloat' };
/** Shared-exponent floats: half the memory of `rgba16float`, and every path filters them. */
export const RGB9E5: Ktx2Target = { transcoder: 'cTFRGB_9E5', format: 'rgb9e5ufloat' };

/** Every format the transcoder writes, for the name it reads each one by. */
const TARGETS: readonly Ktx2Target[] = [ASTC, BC6H, BC7, ETC2_RGB, ETC2_RGBA, RGBA8, RGB9E5];

/**
 * The target that the transcoder knows as `name`, or undefined for a name the engine does not ask
 * it for. The transcoder's task is sent that name alone, and reads the sizes it writes from here.
 */
export function targetOfTranscoder(name: string): Ktx2Target | undefined {
	return TARGETS.find((target) => target.transcoder === name);
}

export { Ktx2Refusal };

/** Bytes in whole MiB, as the limits and the readers of files write them in a refusal. */
function mib(bytes: number): string {
	return `${Math.ceil(bytes / 2 ** 20)} MiB`;
}

/**
 * Reads a KTX2 file's header and level index, by the rules that the asset tool shares
 * (textures/ktx2.js), and throws a `Ktx2Refusal` for a file that the engine does not load: one
 * without ETC1S, UASTC or UASTC HDR data, a cube map or a 3D texture, or one whose level index asks
 * for more than its texels hold.
 */
export function readKtx2Header(file: Uint8Array, limits: FileLimits = FILE_LIMITS): Ktx2Header {
	return readHeader(file, limits.itemBytes);
}

/**
 * Why the engine refuses a file with `header` before it transcodes it, or undefined. Its sides may
 * reach the device's `maxSize`, its layers the shared limit, and its mip levels a chain down to
 * one texel. Its texels in the `format` it becomes may reach the limit of one texture.
 */
export function ktx2TooLarge(
	header: Pick<Ktx2Header, 'width' | 'height' | 'layers' | 'levels'>,
	format: Ktx2Target['format'],
	maxSize: number,
	limits = FILE_LIMITS,
): string | undefined {
	const { width, height, layers, levels } = header;
	if (width > maxSize || height > maxSize)
		return `it is ${width} x ${height} texels, larger than the ${maxSize} a side that this device holds for ${format} textures`;
	if (layers > limits.textureLayers)
		return `it holds ${layers} layers, more than the ${limits.textureLayers} that a texture may hold`;
	const chain = fullChain(width, height);
	if (levels > chain)
		return `it holds ${levels} mip levels, more than the ${chain} that a texture of its size has`;
	const bytes = transcodedBytes(format, width, height, levels, layers);
	if (bytes > limits.itemBytes)
		return `its texels take ${mib(bytes)} as ${format}, more than the ${mib(limits.itemBytes)} that one texture may hold`;
	return undefined;
}

/**
 * The bytes that the transcoder writes for `levels` mip levels of `layers` layers in `format`: the
 * GPU bytes of those levels, as the texture memory rules count them.
 */
export function transcodedBytes(
	format: Ktx2Target['format'],
	width: number,
	height: number,
	levels: number,
	layers: number,
): number {
	return textureBytes(format, width, height, layers, levels);
}
