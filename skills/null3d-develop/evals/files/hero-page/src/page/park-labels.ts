// The add-ons park's labels: one button over each exhibit, named for the add-on it shows, with the
// bytes that the add-on downloaded when the park first came near. The engine moves each button over
// its exhibit; a tap hides the exhibit or shows it again. A label appears once its exhibit has
// loaded, and the labels fade in as the park's stop comes on screen.
import type { ParkLoaded } from '../scene/stages/park.ts';
import { EXHIBITS, type ExhibitKey, labelId } from '../scene/stages/park/labels.ts';
import { STOP } from '../scene/stops.ts';
import { smooth } from '../lib/util.ts';
import type { OverlayFactory } from './overlay.ts';

/** A download's size as the label shows it: kilobytes below a megabyte, then megabytes. */
const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

export const parkLabels: OverlayFactory = (env) => {
	const layer = document.createElement('div');
	layer.className = 'scene-tags park-tags';
	layer.toggleAttribute('hidden-tags', true);
	const buttons = new Map<ExhibitKey, HTMLButtonElement>();
	for (const { key, name, credit } of EXHIBITS) {
		// The engine owns the button's transform, so the tag inside it carries the look and the offset.
		const anchor = document.createElement('div');
		anchor.className = 'park-anchor';
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'scene-tag';
		b.hidden = true;
		b.setAttribute('aria-pressed', 'true');
		if (credit) b.title = credit;
		const label = document.createElement('span');
		label.textContent = name;
		const bytes = document.createElement('span');
		bytes.className = 'scene-tag-size';
		b.append(label, bytes);
		b.addEventListener('pointerdown', (e) => e.stopPropagation());
		b.addEventListener('click', (e) => {
			e.stopPropagation();
			const on = b.getAttribute('aria-pressed') !== 'true';
			b.setAttribute('aria-pressed', String(on));
			env.send('park', 'toggle', key);
		});
		anchor.append(b);
		layer.append(anchor);
		buttons.set(key, b);
	}
	env.stage.append(layer);
	let bound = false;
	let shown = -1;

	return {
		update(presence) {
			const engine = env.engine();
			if (!bound && engine) {
				bound = true;
				for (const { key } of EXHIBITS) {
					const anchor = buttons.get(key)?.parentElement;
					if (anchor) engine.labels.bind(labelId(key), anchor);
				}
			}
			const show = smooth(0.55, 0.85, presence[STOP.addons] ?? 0);
			if (Math.abs(show - shown) < 0.005) return;
			shown = show;
			layer.style.setProperty('--tags', show.toFixed(3));
			layer.toggleAttribute('hidden-tags', show < 0.5);
		},
		message(type, data) {
			if (type !== 'park') return;
			const { key, bytes } = data as ParkLoaded;
			const b = buttons.get(key);
			if (!b) return;
			const span = b.querySelector('.scene-tag-size');
			if (span) span.textContent = size(bytes);
			b.hidden = false;
		},
	};
};
