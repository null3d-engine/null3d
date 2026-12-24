// The panorama worker: reads Radiance and OpenEXR files, and pixels that a sketch computed, off the
// sketch's frames, for `assets.loadEnvironment` and `assets.environmentFromData`. Their loader
// (scene/panorama.ts) starts it with the first of them. Each source arrives with its bytes moved
// here, and its panorama and diffuse light go back in one message that moves their arrays rather
// than copying them. A source that the readers refuse comes back as the reason, so no load waits
// for an answer that does not come.

import { setWorkerMessageHandler } from '../host/services/messaging';
import type { EnvironmentData } from '../scene/environment';
import { type PanoramaFile, panoramaFromPixels, readPanorama } from '../scene/panorama-files';

/** A file's bytes or an image's pixels, to read into a panorama at most `maxSide` texels a side. */
export interface PanoramaRequest {
	id: number;
	source: ArrayBuffer | EnvironmentData;
	maxSide: number;
}

/** The source's panorama and diffuse light, or why the readers refused it. */
export type PanoramaAnswer = { id: number; read: PanoramaFile } | { id: number; error: string };

/** The port that the page's sketch thread sends its requests through, once the start delivers it. */
let port: MessagePort | undefined;

/** Reads one request's source, and answers on the port that the request came through. */
async function handle(event: MessageEvent<PanoramaRequest>): Promise<void> {
	if (!port) return;
	const { id, source, maxSide } = event.data;
	try {
		const read =
			source instanceof ArrayBuffer
				? await readPanorama(source, maxSide)
				: panoramaFromPixels(source, maxSide);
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
