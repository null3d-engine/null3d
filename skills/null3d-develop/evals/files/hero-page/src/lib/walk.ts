// The walk: the tall container the visitor scrolls through to move the camera, and the beats on
// it. A beat is a named moment at a fixed scroll position, with a text panel and a camera pose.
//
// Each position is written once, in the concept's beat table. The table writes both columns onto
// the beat element as custom properties; CSS picks one in the only place the breakpoint lives;
// this module reads the resolved value back on resize. The frame loop reads only cached numbers.
import { poseAt } from './pose.ts';
import type { Beat, Pose } from './types.ts';
import { clamp } from './util.ts';

interface OrbitOptions {
	onTap?: (x: number, y: number) => void;
	enabled: () => boolean;
}

export type Walk = ReturnType<typeof createWalk>;
export type Orbit = ReturnType<typeof createOrbit>;

export function createWalk(walk: HTMLElement, table: readonly Beat[]) {
	const els = table.map((beat) => {
		const el = walk.querySelector<HTMLElement>(`[data-beat="${beat.key}"]`);
		if (!el) throw new Error(`The page has no element for the beat "${beat.key}". Add data-beat="${beat.key}".`);
		el.style.setProperty('--u-wide', String(beat.wide));
		el.style.setProperty('--u-phone', String(beat.phone ?? beat.wide));
		return el;
	});
	let us = table.map((b) => b.wide);
	let span = 1;
	let progress = 0;

	const walkState = {
		els,
		get us() {
			return us;
		},
		get progress() {
			return progress;
		},
		// All getComputedStyle calls live here. A ResizeObserver calls it; the frame loop never does.
		readBeats() {
			us = els.map((el, i) => {
				const v = Number.parseFloat(getComputedStyle(el).getPropertyValue('--u'));
				return Number.isFinite(v) ? v : table[i].wide;
			});
			span = Math.max(1, walk.offsetHeight - window.innerHeight);
		},
		// One bounding-rect read per frame, however long the walk is.
		readScroll() {
			progress = clamp(-walk.getBoundingClientRect().top / span, 0, 1);
			return progress;
		},
		/** The pose at scroll position u, from the stops' measured positions. */
		pose(u: number, out: Pose) {
			return poseAt(table, us, u, out);
		},
	};
	return walkState;
}

// Drag to turn around the focal point. It adds offsets to the authored pose. The offsets stay
// while the visitor looks around, and relax back as they scroll on to the next beat. On touch
// screens `touch-action: pan-y` keeps vertical swipes for scrolling, so a sideways drag turns.
export function createOrbit(el: HTMLElement, { onTap, enabled }: OrbitOptions) {
	const state = { yaw: 0, pitch: 0, vYaw: 0, vPitch: 0, dragging: false };
	let id: number | null = null;
	let x0 = 0;
	let y0 = 0;
	let lx = 0;
	let ly = 0;
	let t0 = 0;
	let scrollAtDown = 0;
	let moved = 0;
	let lastMoveT = 0;

	el.addEventListener('pointerdown', (e) => {
		if (id !== null || (e.pointerType === 'mouse' && e.button !== 0) || !enabled()) return;
		id = e.pointerId;
		x0 = lx = e.clientX;
		y0 = ly = e.clientY;
		t0 = lastMoveT = performance.now();
		scrollAtDown = window.scrollY;
		moved = 0;
		state.vYaw = state.vPitch = 0;
		state.dragging = true;
		el.setPointerCapture?.(e.pointerId);
		el.classList.add('is-dragging');
	});
	el.addEventListener('pointermove', (e) => {
		if (e.pointerId !== id) return;
		const dx = e.clientX - lx;
		const dy = e.clientY - ly;
		lx = e.clientX;
		ly = e.clientY;
		moved = Math.max(moved, Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0));
		const now = performance.now();
		const dt = Math.max(1, now - lastMoveT) / 1000;
		lastMoveT = now;
		const k = 5 / Math.max(320, el.clientWidth);
		state.yaw -= dx * k;
		state.pitch = clamp(state.pitch + dy * k * 0.7, -0.5, 0.75);
		state.vYaw = (-dx * k) / dt;
		state.vPitch = (dy * k * 0.7) / dt;
	});
	const end = (e: PointerEvent) => {
		if (e.pointerId !== id) return;
		id = null;
		state.dragging = false;
		el.classList.remove('is-dragging');
		if (performance.now() - lastMoveT > 80) state.vYaw = state.vPitch = 0;
		// A tap, not a scroll: short, still, and the page did not move under the finger.
		const isTap =
			e.type === 'pointerup' && performance.now() - t0 <= 450 && moved <= 10 && window.scrollY === scrollAtDown;
		if (isTap) onTap?.(e.clientX, e.clientY);
	};
	el.addEventListener('pointerup', end);
	el.addEventListener('pointercancel', end);
	el.addEventListener('dblclick', () => {
		state.yaw = state.pitch = state.vYaw = state.vPitch = 0;
	});

	return {
		state,
		// du is how far the camera parameter moved this frame.
		update(dt: number, du: number) {
			if (!state.dragging) {
				state.yaw += state.vYaw * dt;
				state.pitch = clamp(state.pitch + state.vPitch * dt, -0.5, 0.75);
				const decay = 0.04 ** dt; // inertia fades within about a second
				state.vYaw *= decay;
				state.vPitch *= decay;
			}
			// Keep the offset within half a turn, so relaxing never spins the long way round.
			state.yaw = Math.atan2(Math.sin(state.yaw), Math.cos(state.yaw));
			const relax = Math.exp(-Math.abs(du) * 28);
			state.yaw *= relax;
			state.pitch *= relax;
		},
		reset() {
			state.yaw = state.pitch = state.vYaw = state.vPitch = 0;
		},
	};
}
