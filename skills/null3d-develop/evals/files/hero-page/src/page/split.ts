// The speed stop's split: a line down the middle of the screen and a tag over each half. The scene
// draws the right half's cars as null3D moves them, and the left half's at three.js's frame rate in
// the engine's benchmark of a town with cars on an iPad, which the tags give.
import { smooth } from '../lib/util.ts';
import { STOP } from '../scene/stops.ts';
import { SPLIT_FPS } from '../scene/traffic-shared.ts';
import type { Overlay, OverlayFactory } from './overlay.ts';

export const createSplit: OverlayFactory = (env): Overlay => {
	const el = document.createElement('div');
	el.className = 'split-overlay';
	el.setAttribute('aria-hidden', 'true');
	el.innerHTML =
		`<span class="split-tag split-three">three.js <b>${SPLIT_FPS.three} fps</b></span>` +
		'<span class="split-line"></span>' +
		`<span class="split-tag split-null">null3D <b>${SPLIT_FPS.null3d} fps</b></span>`;
	env.stage.append(el);
	let shown = -1;
	return {
		update(presence) {
			// The split shows while the scene splits its cars, from a third of the way in.
			const p = presence[STOP.speed];
			const k = p > 0.35 ? smooth(0.45, 0.85, p) : 0;
			if (Math.abs(k - shown) < 0.002) return;
			shown = k;
			env.stage.style.setProperty('--split', k.toFixed(3));
			env.stage.style.setProperty('--scrimswap', k.toFixed(3));
		},
	};
};
