// Starts the early downloads of files that a build named, on the page and in the drawing workers. It
// imports nothing: with an import of a host service here, the bundler splits a worker's start into
// many small files.

/**
 * Starts the downloads of the start files together. The renderer and shader modules use the same
 * addresses later, so the browser keeps one module for each and downloads each file once.
 */
export function prefetchStartFiles(files: readonly string[] | undefined): void {
	for (const file of files ?? []) void import(/* @vite-ignore */ file).catch(() => undefined);
}
