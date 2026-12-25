// The native KTX2 transcoder task: the native host's ktx2Transcode hook replaces Basis Universal's
// WebAssembly transcoder, after the same header and size checks that the web task runs.

import { requireDecoderHook } from '../host/services/decoders.native';
import type { TaskResult } from '../workers/tasks';
import { ktx2TooLarge, readKtx2Header, targetOfTranscoder, transcodedBytes } from './ktx2-file';

/** The name of the transcoder's WebAssembly module, as the loader sends it. */
export const TRANSCODER_MODULE = 'basis';

/** What the KTX2 loader asks of the task. */
export interface TranscodeRequest {
	file: ArrayBuffer;
	/** The transcoder's name of the format to write. */
	format: string;
	levels: number;
	layers: number;
	/** The widest and tallest texture the device takes, which the loader read the file against. */
	maxSize: number;
}

/** Transcodes every level and layer that the request asks for into one buffer. */
export async function run(input: unknown, _wasm?: unknown): Promise<TaskResult> {
	const { file, format, levels, layers, maxSize } = input as TranscodeRequest;
	const bytes = new Uint8Array(file);
	const header = readKtx2Header(bytes);
	const engineTarget = targetOfTranscoder(format);
	if (!engineTarget) throw new Error(`the engine has no KTX2 format ${format}`);
	const refused = ktx2TooLarge({ ...header, levels, layers }, engineTarget.format, maxSize);
	if (refused) throw new Error(refused);
	const expected = transcodedBytes(
		engineTarget.format,
		header.width,
		header.height,
		levels,
		layers,
	);
	const texels = requireDecoderHook('ktx2Transcode')(bytes, { format, levels, layers, maxSize });
	if (texels.byteLength !== expected)
		throw new Error(
			`the transcoder wrote ${texels.byteLength} bytes for the file, and its texels take ${expected}`,
		);
	return { output: texels, transfer: [texels] };
}
