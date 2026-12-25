// Writes a cloud as the compressed SPZ file that this add-on reads: a gzip stream around a version 3
// header and the packed attribute arrays. A stream writer cuts a large cloud with `chunkSplats` and
// writes each chunk with `encodeSpz`, so a page can load the chunks that its view asks for.
import { compress } from '@null3d/engine/host/services/streams';
import type { SplatData } from './format';
import { encodeSpzBytes } from './spz-encode';

/**
 * Writes a cloud as a version 3 SPZ file, gzipped as the readers of the format expect. A stream
 * writer cuts a cloud with `chunkSplats` and writes each chunk with this call, then names the files
 * in a stream index. Throws E2101 for a cloud whose arrays do not fit its count.
 *
 * @category api/splats
 */
export async function encodeSpz(data: SplatData): Promise<Uint8Array> {
	return compress('gzip', encodeSpzBytes(data));
}
