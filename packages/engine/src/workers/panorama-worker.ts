// The panorama worker: reads Radiance and OpenEXR files off the sketch's frames, for
// `assets.loadEnvironment`, whose loader (scene/panorama.ts) starts it with the first such file.
// Each file arrives as bytes, and its panorama and diffuse light go back in one message that moves
// their arrays rather than copying them. A file that the readers refuse comes back as the reason,
// so no load waits for an answer that does not come.

import { type PanoramaFile, readPanorama } from '../scene/panorama-files';

/** A file to read, into a panorama at most `maxSide` texels on each side. */
export interface PanoramaRequest {
	id: number;
	file: ArrayBuffer;
	maxSide: number;
}

/** The file's panorama and diffuse light, or why the readers refused it. */
export type PanoramaAnswer = { id: number; read: PanoramaFile } | { id: number; error: string };

/** The port that the page's sketch thread sends its requests through, once the start delivers it. */
let port: MessagePort | undefined;

/** Reads one request's file, and answers on the port that the request came through. */
async function handle(event: MessageEvent<PanoramaRequest>): Promise<void> {
	const { id, file, maxSide } = event.data;
	const worker = (port ?? self) as unknown as Worker;
	try {
		const read = await readPanorama(file, maxSide);
		worker.postMessage({ id, read } satisfies PanoramaAnswer, [
			read.panorama.texels.buffer,
			read.sh.buffer,
		]);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		worker.postMessage({ id, error: reason } satisfies PanoramaAnswer);
	}
}

self.onmessage = (
	event: MessageEvent<PanoramaRequest | { type: 'panorama-port'; port: MessagePort }>,
) => {
	const data = event.data;
	if ('type' in data && data.type === 'panorama-port') {
		port = data.port;
		port.onmessage = handle as (event: MessageEvent<unknown>) => void;
		return;
	}
	void handle(event as MessageEvent<PanoramaRequest>);
};
