// The "On this page" list beside a docs page. It marks the section the reader is in: the last
// heading that has passed the top of the screen.
let stop: (() => void) | null = null;

export function watchDocsToc(article: HTMLElement, toc: HTMLElement) {
	stop?.();
	stop = null;
	const links = new Map<string, HTMLElement>();
	for (const a of toc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) links.set(decodeURIComponent(a.hash.slice(1)), a);
	const headings = [...article.querySelectorAll<HTMLElement>('.docs-body h2[id], .docs-body h3[id]')].filter((h) => links.has(h.id));
	if (!headings.length) return;
	const passed = new Set<HTMLElement>();
	let current: HTMLElement | null = null;
	const mark = () => {
		const last = headings.filter((h) => passed.has(h)).at(-1) ?? null;
		const link = last ? (links.get(last.id) ?? null) : null;
		if (link === current) return;
		current?.removeAttribute('aria-current');
		link?.setAttribute('aria-current', 'location');
		current = link;
	};
	// A heading counts as passed once it is above a line a little below the top bar.
	const io = new IntersectionObserver(
		(entries) => {
			for (const e of entries) {
				if (e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 1) passed.add(e.target as HTMLElement);
				else passed.delete(e.target as HTMLElement);
			}
			mark();
		},
		{ rootMargin: '-96px 0px 0px 0px', threshold: [0, 1] },
	);
	for (const h of headings) io.observe(h);
	stop = () => io.disconnect();
}
