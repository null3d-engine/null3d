// The docs search box. It loads the search list (/docs/search.json: each page's title, area,
// summary and headings) the first time the box gets focus, and shows the best matches under it.
// Arrow keys move through the matches, Enter opens one, and Escape closes the list.
import { esc } from './util.ts';

interface Entry {
	u: string; // the page's address
	t: string; // title
	a: string; // area
	s: string; // summary
	h: [text: string, anchor: string][];
}

interface Hit {
	url: string;
	title: string;
	where: string;
	score: number;
}

const MAX = 12;
let index: Promise<Entry[]> | null = null;
const load = () => (index ??= fetch('/docs/search.json').then((r) => (r.ok ? (r.json() as Promise<Entry[]>) : [])).catch(() => []));

/** The pages and headings that hold every word of the query, best first. */
function search(entries: Entry[], query: string): Hit[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	const has = (text: string) => {
		const t = text.toLowerCase();
		return words.every((w) => t.includes(w));
	};
	const hits: Hit[] = [];
	for (const e of entries) {
		const inTitle = has(e.t);
		if (inTitle || has(`${e.t} ${e.s}`)) hits.push({ url: e.u, title: e.t, where: e.a, score: inTitle ? (e.t.toLowerCase().startsWith(words[0]) ? 0 : 1) : 3 });
		for (const [text, anchor] of e.h) if (has(text)) hits.push({ url: `${e.u}#${anchor}`, title: text, where: e.t, score: 2 });
	}
	return hits.sort((a, b) => a.score - b.score || a.title.length - b.title.length).slice(0, MAX);
}

export function mountDocsSearch() {
	const input = document.querySelector<HTMLInputElement>('.docs-search');
	const list = document.querySelector<HTMLElement>('.docs-search-results');
	if (!input || !list) return;
	let active = -1;
	const items = () => [...list.querySelectorAll<HTMLAnchorElement>('a')];
	const setOpen = (open: boolean) => {
		list.hidden = !open;
		input.setAttribute('aria-expanded', String(open));
	};
	const select = (i: number) => {
		const all = items();
		active = all.length ? (i + all.length) % all.length : -1;
		all.forEach((a, k) => a.setAttribute('aria-selected', String(k === active)));
		all[active]?.scrollIntoView({ block: 'nearest' });
	};
	const render = async () => {
		const query = input.value.trim();
		if (!query) return setOpen(false);
		const hits = search(await load(), query);
		if (input.value.trim() !== query) return; // the reader typed on meanwhile
		list.innerHTML = hits.length
			? hits.map((h) => `<a role="option" href="${esc(h.url)}"><b>${esc(h.title)}</b><span>${esc(h.where)}</span></a>`).join('')
			: '<p class="docs-search-none">No page or heading matches.</p>';
		active = -1;
		setOpen(true);
	};
	input.addEventListener('focus', () => void load(), { once: true });
	input.addEventListener('input', () => void render());
	input.addEventListener('keydown', (e) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (list.hidden) void render();
			select(active + (e.key === 'ArrowDown' ? 1 : -1));
		} else if (e.key === 'Enter') {
			const a = items()[active] ?? items()[0];
			if (a) {
				e.preventDefault();
				a.click();
			}
		} else if (e.key === 'Escape') setOpen(false);
	});
	// Picking a match closes the list and clears the box.
	list.addEventListener('click', (e) => {
		if (!(e.target as Element).closest('a')) return;
		setOpen(false);
		input.value = '';
		input.blur();
	});
	document.addEventListener('pointerdown', (e) => {
		if (!list.hidden && !(e.target as Element).closest('.docs-search-box')) setOpen(false);
	});
}
