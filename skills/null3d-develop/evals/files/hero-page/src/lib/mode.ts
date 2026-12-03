// Day and night. The visitor picks System, Day or Night; System follows the device's light or dark
// setting. The choice sets html[data-mode] for the page's colours at once, and the scene eases a
// single number, `day`, from 0 (night) to 1 (day), so lights, sky and materials blend instead of
// cutting. Under reduced motion the number jumps.
import type { DayNight, Mode, ModeChange, ModeChoice } from './types.ts';
import { store } from './util.ts';

export const MODE_KEY = 'null3d-site:mode';
const CHOICES: readonly ModeChoice[] = ['system', 'day', 'night'];
const isChoice = (v: string | null): v is ModeChoice => (CHOICES as readonly (string | null)[]).includes(v);
const root = document.documentElement;
const darkQuery = matchMedia('(prefers-color-scheme: dark)');

export const TRANSITION_S = 1.6; // how long a flip takes in the scene

const smooth = (t: number) => t * t * (3 - 2 * t);

export function createMode({ reducedMotion }: { reducedMotion: () => boolean }): Mode {
	const saved = store.get('localStorage', MODE_KEY);
	let choice: ModeChoice = isChoice(saved) ? saved : 'system';
	const resolve = (): DayNight => (choice === 'system' ? (darkQuery.matches ? 'night' : 'day') : choice);
	let target = resolve();
	// The eased value and the flip's progress. A flip that starts mid-flip continues from where it is.
	let day = target === 'day' ? 1 : 0;
	let from = day;
	let p = 1;
	const listeners = new Set<(change: ModeChange) => void>();

	function apply() {
		root.dataset.mode = target;
		root.dataset.modeChoice = choice;
		const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
		if (meta) meta.content = target === 'day' ? '#f6f5fb' : '#07060d';
	}
	apply();
	// Colours ease on a flip, never on the first paint.
	requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('mode-ready')));

	function set(next: ModeChoice) {
		if (!isChoice(next)) return;
		choice = next;
		if (next === 'system') store.remove('localStorage', MODE_KEY);
		else store.set('localStorage', MODE_KEY, next);
		retarget();
	}
	function retarget() {
		const t = resolve();
		const changed = t !== target;
		target = t;
		apply();
		if (changed) {
			from = day;
			p = 0;
		}
		for (const fn of listeners) fn({ choice, target, changed });
	}
	darkQuery.addEventListener('change', () => {
		if (choice === 'system') retarget();
	});

	return {
		get choice() {
			return choice;
		},
		get target() {
			return target;
		},
		get day() {
			return day;
		},
		set,
		onChange(fn: (change: ModeChange) => void) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		// Advances the flip by dt seconds and returns the eased value.
		step(dt: number) {
			const goal = target === 'day' ? 1 : 0;
			if (reducedMotion() || p >= 1) {
				day = goal;
				p = 1;
				return day;
			}
			p = Math.min(1, p + dt / TRANSITION_S);
			day = from + (goal - from) * smooth(p);
			return day;
		},
	};
}
