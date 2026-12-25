// The stats overlay's frame rate on a device page, read before the page closes the engine.

/** The part of the engine that closing it uses. */
export interface ClosingEngine {
	stats(show: boolean): void;
	destroy(): Promise<void>;
}

/**
 * The frame rate in the overlay's header text, such as `12 fps`, or 0 for a header with no rate,
 * as before the first frames. The header shows the number, and its unit stays in the text for
 * screen readers.
 */
export function overlayRate(text: string | null): number {
	return Number(/([\d.]+)\s*fps/.exec(text ?? '')?.[1] ?? 0);
}

/**
 * Reads the overlay's frame rate with `read`, then hides the overlay and destroys the engine. A
 * hidden or removed overlay reads as no figure at all, so the rate must come first. Without
 * `read`, the page shows no overlay, and the result is undefined.
 */
export async function closeWithOverlayRate(
	engine: ClosingEngine,
	read: (() => string | null) | undefined,
): Promise<number | undefined> {
	const rate = read ? overlayRate(read()) : undefined;
	if (read) engine.stats(false);
	await engine.destroy();
	return rate;
}
