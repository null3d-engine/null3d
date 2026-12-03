// The colour mode button at the right end of the top bar, just before the GitHub and X links.
// It is one button: each click steps System, Day, Night and back to System, and its icon shows
// the current choice.
import type { Mode, ModeChoice } from './types.ts';

const RAYS = 'M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4';
const icon = (body: string) => `<svg viewBox="0 0 20 20" aria-hidden="true">${body}</svg>`;
const ICONS = {
	system: icon(`<circle cx="10" cy="10" r="3.2"/><path class="fill" d="M10 6.8a3.2 3.2 0 0 1 0 6.4z"/><path d="${RAYS}"/>`),
	day: icon(`<circle cx="10" cy="10" r="3.2"/><path d="${RAYS}"/>`),
	night: icon('<path d="M16.2 11.7A6.8 6.8 0 0 1 8.3 3.8a6.8 6.8 0 1 0 7.9 7.9z"/>'),
};
const LABELS = { system: 'System', day: 'Day', night: 'Night' };
const ORDER: readonly ModeChoice[] = ['system', 'day', 'night'];

export function mountModeSwitch(mode: Mode) {
	const end = document.querySelector('.site-nav .nav-end');
	if (!end || end.querySelector('.mode-cycle')) return;
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'mode-cycle';
	end.prepend(button);

	const nextChoice = () => ORDER[(ORDER.indexOf(mode.choice) + 1) % ORDER.length];
	function render() {
		button.innerHTML = ICONS[mode.choice];
		button.setAttribute('aria-label', `Colour mode: ${LABELS[mode.choice]}. Switch to ${LABELS[nextChoice()]}`);
		button.title = `Colour mode: ${LABELS[mode.choice]}`;
	}
	button.addEventListener('click', () => mode.set(nextChoice()));
	mode.onChange(render);
	render();
}
