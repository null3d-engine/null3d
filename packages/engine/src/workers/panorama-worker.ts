// The panorama worker: reads Radiance and OpenEXR files off the sketch's frames, for
// `assets.loadEnvironment`, whose loader (scene/panorama.ts) starts it with the first such file.
// Each file arrives as bytes, and its panorama and diffuse light go back in one message that moves
// their arrays rather than copying them. A file that the readers refuse comes back as the reason,
// so no load waits for an answer that does not come.

import { setWorkerMessageHandler } from '../host/services/messaging';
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
	if (!port) return;
	const { id, file, maxSide } = event.data;
	try {
		const read = await readPanorama(file, maxSide);
		port.postMessage({ id, read } satisfies PanoramaAnswer, [
			read.panorama.texels.buffer,
			read.sh.buffer,
		]);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		port.postMessage({ id, error: reason } satisfies PanoramaAnswer);
	}
}

// The page delivers the port before it sends any request, and the global keeps that message until
// this script runs.
setWorkerMessageHandler((event: MessageEvent<{ type?: string; port?: MessagePort }>) => {
	const data = event.data;
	if (data.type !== 'panorama-port' || !data.port) return;
	port = data.port;
	port.onmessage = handle as (event: MessageEvent<unknown>) => void;
});
