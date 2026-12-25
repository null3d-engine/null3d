// Whether the app around the page ends, which the engine's workers ask before they start work of their
// own. A browser ends a page with everything in it, so a web page never says so.

/** True when the app ends, so the engine starts no more work of its own. */
export const appEnds = (): boolean => false;
