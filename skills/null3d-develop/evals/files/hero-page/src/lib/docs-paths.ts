// The addresses of docs pages, shared by the site and the build. A page's id is its path under the
// engine's docs/ folder without .md. The docs home, id "index", lives at /docs/.

export const pageUrl = (id: string) => (id === 'index' ? '/docs/' : `/docs/${id}/`);

/** The id of the docs page at an address path, or null for a path outside /docs. */
export function pageIdFromPath(pathname: string): string | null {
	if (pathname !== '/docs' && !pathname.startsWith('/docs/')) return null;
	const rest = pathname
		.slice('/docs'.length)
		.replace(/\/index\.html$/, '')
		.replace(/^\/+|\/+$/g, '');
	return rest || 'index';
}
