// The words that a failed demo shows. A full GPU memory, a lost GPU and a browser that was too busy
// each get a plain sentence that names that cause, rather than the engine's message about whichever
// WebGPU call happened to fail. Only an error that speaks of full memory is called one.

import type { EngineError } from '@null3d/engine';

/** The words that WebKit throws when the GPU device is already gone. */
const GPU_LOSS_TEXT =
	/Unable to (create|begin|make|finish|write|map)|GPU\s*device(\s+was)?\s+lost/i;

/** The words of a browser or a driver that has no memory left. */
const MEMORY_TEXT = /out of memory|not enough memory/i;

/** The words of a copy into memory that a busy browser did not hand out. */
const BUSY_TEXT = /Range consisting of offset and length are out of bounds/i;

/** What a demo shows on a device that cannot draw its scene, or only at a crawl. */
export const TOO_HEAVY_TEXT = 'This device is not powerful enough for this scene.';

/** What a failed demo shows, and whether a retry at low quality is worth offering. */
export interface DemoFailure {
	text: string;
	retry: boolean;
}

/**
 * The text that a failed demo shows. A GPU loss, a full memory, a browser that was too busy and a
 * refused shader of the engine get a plain sentence; any other failure keeps the engine's own message.
 */
export function friendlyFailure(error: unknown): DemoFailure {
	const { code, gpu } = (error ?? {}) as Partial<EngineError>;
	const message = error instanceof Error ? error.message : String(error);
	if (code === 'E1309')
		return {
			text: 'The graphics driver of this device cannot draw this scene with WebGPU. Update the browser, then load the page again.',
			retry: false,
		};
	// The lowest quality level has failed already, so a retry at low quality would fail again.
	if (gpu?.cause === 'too-heavy') return { text: TOO_HEAVY_TEXT, retry: false };
	const drawing = code === 'E1302' || code === 'E1404';
	if (drawing && MEMORY_TEXT.test(message))
		return {
			text: 'The device ran out of graphics memory, so this scene stopped. Close other tabs, then try again at low quality.',
			retry: true,
		};
	if (drawing && BUSY_TEXT.test(message))
		return {
			text: 'The browser was too busy to draw this scene, so it stopped. Load the page again, or try it at low quality.',
			retry: true,
		};
	if (code === 'E1302' || (drawing && GPU_LOSS_TEXT.test(message)))
		return {
			text: 'The browser took the graphics processor away from this scene, so it stopped. Close other tabs, then try again at low quality.',
			retry: true,
		};
	return { text: message, retry: false };
}

/** The page's address with the lowest preset, for a retry after a GPU memory failure. */
export function lowQualityHref(href: string): string {
	const url = new URL(href);
	url.searchParams.set('preset', 'low');
	return url.toString();
}
