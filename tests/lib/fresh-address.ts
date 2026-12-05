// The address of a texture load that starts from empty caches. A real file takes a fresh query, which
// reaches the server and busts the browser's cache. A production build inlines a small file as a
// data URL, where a query cannot be resolved at all: the URL constructor throws, so the load fails
// before any fetch. Such an address takes a fragment instead, which keeps the loads apart without
// touching the bytes.

/**
 * The address of a load, with `fresh` added so that no cached answer is used. Without `fresh`, the
 * address is the one given.
 *
 * @param address A file's address, or a data URL that a production build inlined.
 * @param fresh The value that keeps this load apart from earlier ones.
 */
export function freshAddress(address: string | URL, fresh?: string): string {
	const url = new URL(address);
	if (fresh === undefined) return url.href;
	if (url.protocol === 'data:') url.hash = `fresh=${fresh}`;
	else url.searchParams.set('fresh', fresh);
	return url.href;
}
