// The 2D canvas host service, native side. A platform 2D surface is not implemented yet, so the
// service reports no offscreen canvas and refuses a drawing canvas with a clear error.

/** Refuses a drawing canvas; the native host has no 2D canvas. */
export function create2dCanvas(
	_width: number,
	_height: number,
	_options?: { readonly willReadFrequently?: boolean },
): never {
	throw new Error('null3D: 2D canvas is not available on the native host yet.');
}

/** Refuses an offscreen canvas; the native host has no 2D canvas. */
export function createOffscreenCanvas(): never {
	throw new Error('null3D: OffscreenCanvas is not available on the native host.');
}

/** The native host has no OffscreenCanvas. */
export function offscreenCanvasAvailable(): boolean {
	return false;
}

/** The native host has no HTML canvas to transfer. */
export function transferControlToOffscreenAvailable(): boolean {
	return false;
}

/** Refuses the WebGL2 probe canvas; the native host does not draw with WebGL2. */
export function createProbeCanvas(): never {
	throw new Error('null3D: WebGL2 is not available on the native host.');
}
