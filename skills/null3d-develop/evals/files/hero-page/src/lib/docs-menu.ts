// The docs links on a phone. Wide screens show them as a sidebar. On a phone they fold behind one
// "Menu" bar that names the current area, so the article starts on the first screen instead of
// below a long list of links. The link to llms.txt stays outside the fold, at the top.
export function mountDocsMenu() {
	const side = document.querySelector<HTMLElement>('.docs-side');
	if (!side || side.querySelector('.docs-menu-btn')) return;
	const area = side.querySelector<HTMLElement>('a[aria-current="page"]')?.dataset.area ?? '';
	const llms = side.querySelector('.docs-llms');

	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = 'docs-menu-btn';
	btn.setAttribute('aria-expanded', 'false');
	btn.setAttribute('aria-controls', 'docs-menu-list');
	btn.innerHTML = `<span>Menu</span><span class="docs-menu-area"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
	btn.querySelector('.docs-menu-area')!.textContent = area; // the button's markup holds this span
	const list = document.createElement('div');
	list.className = 'docs-menu-list';
	list.id = 'docs-menu-list';
	list.append(...[...side.childNodes].filter((n) => n !== llms));
	side.append(...(llms ? [llms] : []), btn, list);

	const setOpen = (open: boolean) => btn.setAttribute('aria-expanded', String(open));
	btn.addEventListener('click', () => setOpen(btn.getAttribute('aria-expanded') !== 'true'));
	// Picking a page closes the menu.
	list.addEventListener('click', (e) => {
		if ((e.target as Element).closest('a')) setOpen(false);
	});
	side.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') {
			setOpen(false);
			btn.focus();
		}
	});
}
