// The docs view's pages. Each page at /docs/<id>/ is a document of its own, which the build writes
// with its article in place. Moving to another page inside the site loads only that page's article
// (/docs/<id>/page.json) and puts it in the view, so the scene behind the home page stays alive.
import { pageUrl } from './docs-paths.ts';
import { mountDocsSearch } from './docs-search.ts';
import { watchDocsToc } from './docs-toc.ts';
import { esc } from './util.ts';

interface Fragment {
	id: string;
	title: string;
	area: string;
	article: string;
	toc: string;
}

let article: HTMLElement | null = null;
let toc: HTMLElement | null = null;
const fragments = new Map<string, Promise<Fragment | null>>();

function fragment(id: string): Promise<Fragment | null> {
	let f = fragments.get(id);
	if (!f) {
		f = fetch(`${pageUrl(id)}page.json`)
			.then((r) => (r.ok ? (r.json() as Promise<Fragment>) : null))
			.catch(() => null);
		fragments.set(id, f);
		// A failed load is tried again on the next visit.
		f.then((x) => x ?? fragments.delete(id));
	}
	return f;
}

const NOT_FOUND = (id: string) => `<div class="page-head">
	<p class="eyebrow">Docs</p>
	<h1 tabindex="-1" data-route-focus>Page not found</h1>
</div>
<div class="docs-body"><p>The docs have no page <code>${esc(id)}</code>. The <a href="/docs/">docs home</a> lists every page.</p></div>`;

export function mountDocsPages() {
	article = document.querySelector<HTMLElement>('.docs-article');
	toc = document.querySelector<HTMLElement>('.docs-toc');
	if (!article) return;
	mountDocsSearch();
	// The copy button of each code block.
	article.addEventListener('click', (e) => {
		const button = (e.target as Element).closest<HTMLButtonElement>('.code-copy');
		const code = button?.parentElement?.querySelector('pre');
		if (!button || !code) return;
		navigator.clipboard?.writeText(code.textContent ?? '').then(
			() => {
				button.textContent = 'Copied';
				setTimeout(() => (button.textContent = 'Copy'), 1500);
			},
			() => {},
		);
	});
}

/** Shows one page in the docs view. The page the document was served with is already there. */
export async function showDocsPage(id: string) {
	if (!article) return;
	if (article.dataset.doc !== id) {
		const f = await fragment(id);
		article.innerHTML = f ? f.article : NOT_FOUND(id);
		article.dataset.doc = id;
		if (toc) toc.innerHTML = f?.toc ?? '';
		document.title = f?.title ?? 'Page not found · null3D docs';
		document.querySelector('link[rel="canonical"]')?.setAttribute('href', `https://null3d.dev${pageUrl(id)}`);
	} else {
		document.title = document.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? document.title;
	}
	let area = '';
	for (const a of document.querySelectorAll<HTMLElement>('.docs-side a[data-doc]')) {
		if (a.dataset.doc === id) {
			a.setAttribute('aria-current', 'page');
			area = a.dataset.area ?? '';
			// The folded reference list opens to show its current page.
			const fold = a.closest('details');
			if (fold) fold.open = true;
		} else a.removeAttribute('aria-current');
	}
	// The phone menu bar names the page's area.
	const areaEl = document.querySelector('.docs-menu-area');
	if (areaEl) areaEl.textContent = area || (article.querySelector('.eyebrow')?.textContent ?? '');
	if (toc) watchDocsToc(article, toc);
}
