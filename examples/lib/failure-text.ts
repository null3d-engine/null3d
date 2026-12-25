// The words that a failed demo shows. A device that ran out of GPU memory gets one plain sentence
// and a retry at low quality, rather than the engine's message about whichever WebGPU call happened
// to fail after the browser took the device away.

import type { EngineError } from '@null3d/engine';
import { url as hostUrl } from '@null3d/engine/host/services/url';

/** The words that WebKit throws when the GPU device is already gone. */
const GPU_LOSS_TEXT =
	/Unable to (create|begin|make|finish|write|map)|Range consisting of offset and length are out of bounds|GPU\s*device(\s+was)?\s+lost|out of memory/i;

/** What a demo shows on a device that cannot draw its scene, or only at a crawl. */
export const TOO_HEAVY_TEXT = 'This device is not powerful enough for this scene.';

/** What a failed demo shows, and whether a retry at low quality is worth offering. */
export interface DemoFailure {
	text: string;
	retry: boolean;
}

/**
 * The text that a failed demo shows. A GPU loss, a full memory and a refused shader of the engine
 * get a plain sentence; any other failure keeps the engine's own message.
 */
export function friendlyFailure(error: unknown): DemoFailure {
	const { code, gpu } = (error ?? {}) as Partial<EngineError>;
	const message = error instanceof Error ? error.message : String(error);
	if (code === 'E1309')
		return {
			text: 'The graphics driver of this device cannot draw this scene with WebGPU. Update the browser, then load the page again.',
			retry: false,
		};
	const lost = code === 'E1302' || (code === 'E1404' && GPU_LOSS_TEXT.test(message));
	if (!lost) return { text: message, retry: false };
	// The lowest quality level has failed already, so a retry at low quality would fail again.
	if (gpu?.cause === 'too-heavy') return { text: TOO_HEAVY_TEXT, retry: false };
	return {
		text: 'The device ran out of graphics memory, so this scene stopped. Close other tabs, then try again at low quality.',
		retry: true,
	};
}

/** The page's address with the lowest preset, for a retry after a GPU memory failure. */
export function lowQualityHref(href: string): string {
	const url = hostUrl(href);
	url.searchParams.set('preset', 'low');
	return url.toString();
}
