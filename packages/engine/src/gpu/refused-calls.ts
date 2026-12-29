/**
 * The page's report of the WebGL2 calls that the context refused, which left no other trace. Kept
 * apart from the shader variant lookup so tests that read the message need no shader build.
 */
export function refusedCallsError(errors: string): string {
	return `null3D: WebGL2 refused calls of the engine or the page's own code (${errors}), and the picture can lack what they draw. The browser's console names each call when the page draws without threads (?threads=off).`;
}
