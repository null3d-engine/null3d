// In-site navigation between the home page, the docs and the demos, inside one document, so the
// 3D scene can stay alive while the visitor reads another page.
//
// Addresses:
//   /                 the home page; /#<section> scrolls to one of its sections
//   /#demos           the demos page; /#demos/<name> opens one demo in its pop-up over it
//   /docs/<id>/       one docs page, which is also a document of its own on the server, so a
//                     search engine or an agent reads it whole; /docs/<id>/#<heading> scrolls to a
//                     heading. The older /#docs/<id> moves to it.
//
// Scroll position follows three rules:
//   1. A link to a section or a heading scrolls to it.
//   2. Back and forward restore the position the visitor left that entry at.
//   3. A link to a new page starts at the top.
// Every programmatic scroll is instant, except a smooth scroll within the page already showing. A
// smooth reset would animate while the new page swaps in, and the browser would clamp it partway
// down a shorter page.
import { mountDemoModal } from './demo-modal.ts';
import { mountDocsMenu } from './docs-menu.ts';
import { pageIdFromPath, pageUrl } from './docs-paths.ts';
import { mountDocsPages, showDocsPage } from './docs-pages.ts';

export const ROUTES = {
	home: 'null3D: a fast 3D engine for the web, made for coding agents',
	docs: 'Docs · null3D',
	demos: 'Demos · null3D',
};

export type Route = keyof typeof ROUTES;

// How a route was reached, and where its page should scroll to.
export interface RouteHow {
	anchor?: string;
	y?: number;
	focus?: boolean;
	restored?: boolean;
	initial?: boolean;
}

// What each history entry of this document holds.
interface EntryState {
	key?: string;
	route?: Route;
	sub?: string | null;
	y?: number;
	fromPage?: boolean;
}

interface RouterOptions {
	onRoute(next: Route, prev: Route | null, how: RouteHow): void;
	reducedMotion: () => boolean;
}

// Where an address leads: a route, the page or demo within it, and a section or heading.
interface Place {
	route: Route;
	sub: string | null;
	anchor: string | null;
}

const entryState = (): EntryState | null => history.state;

const newKey = () => Math.random().toString(36).slice(2, 10);

/** The place an address names. The older /#docs/<id> names the docs page it moved to. */
function placeOf(url: URL): Place {
	const hash = decodeURIComponent(url.hash.slice(1));
	const doc = pageIdFromPath(url.pathname);
	if (doc !== null) return { route: 'docs', sub: doc, anchor: hash || null };
	if (hash === 'docs' || hash.startsWith('docs/')) return { route: 'docs', sub: hash.slice(5) || 'index', anchor: null };
	if (hash === 'demos' || hash.startsWith('demos/')) return { route: 'demos', sub: hash.slice(6) || null, anchor: null };
	return { route: 'home', sub: null, anchor: hash && hash !== 'home' ? hash : null };
}

/** The address of a place. */
function urlOf({ route, sub, anchor }: Place): string {
	if (route === 'docs') return pageUrl(sub ?? 'index') + (anchor ? `#${anchor}` : '');
	if (route === 'demos') return sub ? `/#demos/${sub}` : '/#demos';
	return anchor ? `/#${anchor}` : '/';
}

// Positions also go to sessionStorage, keyed by history entry, a few times a second while the
// visitor scrolls. Chrome drops a history.replaceState made during pagehide on a reload, so the
// history state alone cannot carry the position across one.
const SCROLL_KEY = 'null3d-site:scroll:';
const saveY = (key: string, y: number) => {
	try {
		sessionStorage.setItem(SCROLL_KEY + key, String(Math.round(y)));
	} catch {}
};
const loadY = (key: string) => {
	try {
		const v = sessionStorage.getItem(SCROLL_KEY + key);
		return v == null ? undefined : Number(v);
	} catch {
		return undefined;
	}
};

export function createRouter({ onRoute, reducedMotion }: RouterOptions) {
	history.scrollRestoration = 'manual';
	mountDocsPages();
	mountDocsMenu();
	// Closing a demo goes back when the visitor came to it from this document, and otherwise
	// replaces the address with the demos page. A demo opened over a docs page just closes.
	const modal = mountDemoModal({
		onClose() {
			if (route !== 'demos') modal.shut();
			else if (entryState()?.fromPage) history.back();
			else {
				history.replaceState({ ...(entryState() ?? {}), sub: null }, '', '/#demos');
				sub = null;
				modal.shut();
			}
		},
	});
	const views = [...document.querySelectorAll<HTMLElement>('[data-route-view]')];
	const docsView = document.querySelector<HTMLElement>('[data-route-view="docs"]');
	const positions = new Map<string, number>(); // entry key -> scroll offset, for this document's entries
	let entryKey = entryState()?.key ?? newKey();
	let route: Route | null = null;
	let sub: string | null = null;
	let lastY = window.scrollY;
	let showing = 0; // the newest navigation; an older one that finishes late does nothing

	let saveTimer = 0;
	addEventListener(
		'scroll',
		() => {
			lastY = window.scrollY;
			positions.set(entryKey, lastY);
			if (!saveTimer)
				saveTimer = window.setTimeout(() => {
					saveTimer = 0;
					saveY(entryKey, lastY);
				}, 250);
		},
		{ passive: true },
	);

	// Write the current entry's position into its history state. This runs once per navigation
	// and on pagehide, never per scroll event: browsers throttle history calls.
	const tagCurrent = () => {
		lastY = window.scrollY; // the live value: a scroll event may not have fired yet
		saveY(entryKey, lastY);
		history.replaceState({ ...(entryState() ?? {}), key: entryKey, route, sub, y: lastY }, '');
	};

	const scrollToY = (y: number) => window.scrollTo({ top: y, left: 0, behavior: 'instant' });

	/** The element an anchor names, in the docs page when the docs show, else in the home page. */
	const anchorTarget = (next: Route, anchor: string) =>
		next === 'docs' ? (docsView?.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`) ?? null) : document.getElementById(anchor);

	async function show(next: Route, how: RouteHow, nextSub: string | null = null) {
		const ticket = ++showing;
		const prev = route;
		const samePage = prev === next && sub === nextSub;
		route = next;
		sub = nextSub;
		for (const el of views) el.hidden = el.dataset.routeView !== next;
		document.documentElement.classList.add('routed');
		document.documentElement.classList.toggle('route-home', next === 'home');
		document.documentElement.classList.toggle('route-docs', next === 'docs');
		if (next !== 'docs') document.title = ROUTES[next];
		for (const a of document.querySelectorAll<HTMLElement>('[data-nav]')) {
			if (a.dataset.nav === next) a.setAttribute('aria-current', 'page');
			else a.removeAttribute('aria-current');
		}
		if (next === 'docs') await showDocsPage(nextSub ?? 'index');
		if (ticket !== showing) return;

		const target = how.anchor ? anchorTarget(next, how.anchor) : null;
		if (target) target.scrollIntoView({ block: 'start', behavior: reducedMotion() || !samePage ? 'instant' : 'smooth' });
		else {
			scrollToY(how.y ?? 0);
			// Late layout (web fonts, a panel that grows) can move the page after this scroll.
			// Apply the position once more when fonts are ready, unless the visitor has moved.
			if (how.y !== undefined && how.y > 0 && document.fonts) {
				const want = how.y;
				const moved = () => Math.abs(window.scrollY - lastY) > 1;
				document.fonts.ready.then(() => {
					if (route === next && !moved() && Math.abs(window.scrollY - want) > 1) scrollToY(want);
				});
			}
		}
		lastY = window.scrollY;
		if (how.focus) {
			const heading = document.querySelector<HTMLElement>(`[data-route-view="${next}"] [data-route-focus]`);
			heading?.focus({ preventScroll: true });
		}
		// The demo pop-up opens last, so it takes the focus.
		if (next === 'demos' && nextSub && modal.has(nextSub)) modal.open(nextSub);
		else modal.shut();
		onRoute(next, prev, how);
	}

	function go(place: Place) {
		// A demo opens over the page the visitor is on, so the page keeps its place.
		const overlay = place.route === 'demos' && !!place.sub && route === 'demos';
		// A heading of the page already showing is a scroll within it.
		const within = place.route === route && place.sub === sub && !!place.anchor;
		const y = overlay || within ? window.scrollY : 0;
		tagCurrent();
		entryKey = newKey();
		history.pushState({ key: entryKey, route: place.route, sub: place.sub, fromPage: overlay || place.route === 'demos', y }, '', urlOf(place));
		show(place.route, place.anchor ? { anchor: place.anchor } : { y, focus: place.route !== 'home' && !overlay }, place.sub);
	}

	addEventListener('popstate', (e) => {
		// The entry the visitor just left. With manual restoration the browser has not scrolled
		// yet, so scrollY is still that entry's live position.
		positions.set(entryKey, window.scrollY);
		saveY(entryKey, window.scrollY);
		const state: EntryState = e.state ?? {};
		entryKey = state.key ?? newKey();
		const place = placeOf(new URL(location.href));
		const saved = positions.get(entryKey) ?? state.y ?? loadY(entryKey);
		if (!e.state) history.replaceState({ key: entryKey, route: place.route, sub: place.sub }, '');
		// A new entry made by a link to a heading has no position yet: it scrolls to the heading.
		show(place.route, saved === undefined && place.anchor ? { anchor: place.anchor } : { y: saved ?? 0, restored: true }, place.sub);
	});

	addEventListener('pagehide', tagCurrent);

	document.addEventListener('click', (e) => {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		const a = (e.target as Element).closest?.<HTMLAnchorElement>('a[href]');
		if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
		// A demo link in a docs page opens the demo over the page.
		if (route === 'docs' && a.dataset.demo && modal.has(a.dataset.demo)) {
			e.preventDefault();
			modal.open(a.dataset.demo, a);
			return;
		}
		const href = a.getAttribute('href') ?? '';
		const url = new URL(href, location.href);
		if (url.origin !== location.origin) return;
		// A bare #name within the docs is a heading of the page showing.
		if (href.startsWith('#') && route === 'docs') {
			const anchor = decodeURIComponent(href.slice(1));
			if (!anchorTarget('docs', anchor)) return;
			e.preventDefault();
			go({ route: 'docs', sub, anchor });
			return;
		}
		// Only the site's own pages: files such as llms.txt or a page's markdown load as they are.
		if (url.pathname !== '/' && pageIdFromPath(url.pathname) === null) return;
		const place = placeOf(url);
		if (place.route === 'home' && place.anchor && !document.getElementById(place.anchor)) return;
		e.preventDefault();
		go(place);
	});

	return {
		get route() {
			return route;
		},
		go(token: string) {
			go(placeOf(new URL(token.startsWith('/') ? token : `/#${token}`, location.href)));
		},
		// The first route of this document. A reload keeps the position the visitor left at.
		start() {
			const place = placeOf(new URL(location.href));
			// The older /#docs/<id> address moves to the page's own address.
			if (place.route === 'docs' && pageIdFromPath(location.pathname) === null) history.replaceState(history.state, '', urlOf(place));
			const saved = entryState()?.y ?? loadY(entryKey);
			// A reload or a history traversal returns to where the visitor was, as browsers do,
			// even when the address ends in a section link.
			const type = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
			const returning = saved != null && (type === 'reload' || type === 'back_forward');
			history.replaceState({ ...(entryState() ?? {}), key: entryKey, route: place.route, sub: place.sub }, '');
			if (place.anchor && !returning) {
				show(place.route, { anchor: place.anchor, initial: true }, place.sub);
				return;
			}
			show(place.route, { y: saved ?? 0, restored: (saved ?? 0) > 0, initial: true }, place.sub);
		},
	};
}
