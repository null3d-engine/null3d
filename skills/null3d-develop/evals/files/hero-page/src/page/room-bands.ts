// The presets stop's bands over the canvas. Wide screens show five upright bands, from the lowest
// tier to Ultra; phones show three rows: the device's own preset, and the lightest and the
// heaviest of the others. The device's own band is the live canvas. The others are stills of the
// same view at their presets, placed to line up with it: the camera holds still at this stop, and
// the lens keeps the height of the scene fixed on wide screens and its width on tall ones, so a
// still that fits that side lines up at any size. The band reads the device's preset when the stop
// starts to show, and holds it while the stop is on screen.
import { smooth } from '../lib/util.ts';
import { NARROW_PX, STOP, tallZoom, ZOOM_T } from '../scene/stops.ts';
import type { OverlayFactory } from './overlay.ts';
import { BAND_NAMES, BANDS, type Band, STILL, type StillShape, stillUrl } from './room-stills.ts';

interface BandView {
	el: HTMLElement;
	tag: HTMLElement;
	day: HTMLImageElement;
	night: HTMLImageElement;
}

/**
 * Where a phone's three rows meet, as parts of the screen's height: the top row holds the blinds,
 * the middle the windows and the sofa, and the last the polished floor.
 */
const ROW_SPLITS = [0, 0.36, 0.58, 1] as const;

/** What the room stage reports of the device's quality. */
interface RoomQuality {
	preset: Band;
	lowest: boolean;
}

export const createRoomBands: OverlayFactory = (env) => {
	const at = STOP.presets;
	const root = document.createElement('div');
	root.className = 'room-bands';
	root.setAttribute('aria-hidden', 'true');
	env.stage.append(root);

	const views = {} as Record<Band, BandView>;
	for (const band of BANDS) {
		const el = document.createElement('div');
		el.className = 'room-band';
		const still = () => {
			const img = new Image();
			img.className = 'room-still';
			img.alt = '';
			img.decoding = 'async';
			return img;
		};
		const day = still();
		const night = still();
		const tag = document.createElement('span');
		tag.className = 'room-band-tag';
		el.append(day, night, tag);
		root.append(el);
		views[band] = { el, tag, day, night };
	}

	let reported: Band | null = null;
	let held: Band | null = null;
	let width = 0;
	let height = 0;
	let laidOut = '';
	const measure = () => {
		width = env.stage.clientWidth;
		height = env.stage.clientHeight;
		laidOut = '';
	};
	new ResizeObserver(measure).observe(env.stage);
	measure();

	const deviceBand = (): Band => reported ?? env.engine()?.mode.preset ?? 'low';

	/** The bands a screen shows: all five, or on a phone the device's and the two ends of the others. */
	function bandsFor(device: Band, narrow: boolean): Band[] {
		if (!narrow) return [...BANDS];
		const others = BANDS.filter((b) => b !== device);
		const keep = new Set<Band>([others[0], device, others[others.length - 1]]);
		return BANDS.filter((b) => keep.has(b));
	}

	function layOut(device: Band) {
		const narrow = width < NARROW_PX;
		const shape: StillShape = tallZoom(width / Math.max(1, height), ZOOM_T[at]) < 1 ? 'phone' : 'wide';
		const key = `${width}x${height}:${device}:${shape}`;
		if (key === laidOut) return;
		laidOut = key;
		const shown = bandsFor(device, narrow);
		const still = STILL[shape];
		const scale = shape === 'phone' ? width / still.width : height / still.height;
		const iw = still.width * scale;
		const ih = still.height * scale;
		const ix = (width - iw) / 2;
		const iy = (height - ih) / 2;
		root.classList.toggle('is-rows', narrow);
		for (const band of BANDS) {
			const view = views[band];
			const i = shown.indexOf(band);
			view.el.hidden = i < 0;
			if (i < 0) continue;
			const n = shown.length;
			const left = narrow ? 0 : (i * width) / n;
			const top = narrow ? ROW_SPLITS[i] * height : 0;
			Object.assign(view.el.style, {
				left: `${left}px`,
				top: `${top}px`,
				width: `${narrow ? width : width / n}px`,
				height: `${narrow ? (ROW_SPLITS[i + 1] - ROW_SPLITS[i]) * height : height}px`,
			});
			const live = band === device;
			view.el.classList.toggle('is-live', live);
			view.tag.innerHTML = live ? `<b>${BAND_NAMES[band]}</b> this device` : `<b>${BAND_NAMES[band]}</b>`;
			for (const [img, mode] of [
				[view.day, 'day'],
				[view.night, 'night'],
			] as const) {
				Object.assign(img.style, { left: `${ix - left}px`, top: `${iy - top}px`, width: `${iw}px`, height: `${ih}px` });
				img.dataset.src = live ? '' : stillUrl(band, shape, mode);
			}
		}
	}

	/** Loads the stills of the colour mode that shows, once the stop is near. */
	function load() {
		const mode = env.mode.target;
		for (const band of BANDS) {
			const view = views[band];
			if (view.el.hidden) continue;
			const img = mode === 'day' ? view.day : view.night;
			const src = img.dataset.src ?? '';
			if (src && img.getAttribute('src') !== src) img.src = src;
		}
	}

	return {
		update(presence) {
			const p = presence[at];
			const near = (presence[at - 1] ?? 0) + p + (presence[at + 1] ?? 0) > 0;
			if (p > 0 && held === null) held = deviceBand();
			else if (p === 0) held = null;
			// The stills match only the held camera, so the bands show once it has arrived.
			const show = smooth(0.94, 1, p);
			env.stage.style.setProperty('--room-bands', show.toFixed(3));
			root.hidden = !near;
			if (!near) return;
			layOut(held ?? deviceBand());
			load();
			const day = env.mode.day;
			for (const band of BANDS) {
				const view = views[band];
				if (view.el.hidden) continue;
				const ready = view.el.classList.contains('is-live') || (env.mode.target === 'day' ? view.day : view.night).naturalWidth > 0;
				view.el.classList.toggle('is-ready', ready);
				view.day.style.opacity = view.day.naturalWidth > 0 ? String(day) : '0';
				view.night.style.opacity = view.night.naturalWidth > 0 ? String(1 - day) : '0';
			}
		},
		message(type, data) {
			if (type !== 'room') return;
			const q = data as RoomQuality;
			reported = q.lowest ? 'lowest' : q.preset;
		},
	};
};
