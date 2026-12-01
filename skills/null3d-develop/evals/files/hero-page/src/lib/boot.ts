// The page runtime. The page works without the scene: the text and a poster of the scene come
// first, from the HTML. Then the engine starts, and its canvas fades in over the poster once the
// first frame is drawn and the camera stands where the scroll says. Each animation frame, the page
// reads the scroll and the drag, and sends the sketch the view only when it changed.
//
// Failures all lead to the poster: no JavaScript, a browser the engine cannot run, a GPU that
// fails, a tab that crashed on its last start, and a visitor who asks to save data.
import type { Engine, EngineError } from '@null3d/engine';
import { OVERLAYS } from '../page/index.ts';
import type { Overlay, OverlayEnv } from '../page/overlay.ts';
import type { StartData } from '../scene/sketch.ts';
import { BEATS, STOP } from '../scene/stops.ts';
import { createMode } from './mode.ts';
import { mountModeSwitch } from './mode-switch.ts';
import { createPose } from './pose.ts';
import { createRouter } from './router.ts';
import { type SceneInfo, type SceneOffReason, type SiteReport, type SiteStatus, VIEW } from './types.ts';
import { store } from './util.ts';
import { createOrbit, createWalk } from './walk.ts';

const CRASH_KEY = 'null3d-site:scene-start';
const REDUCED_KEY = 'null3d-site:reduced-motion';
/** A start that has drawn for this long counts as a start that did not crash. */
const SAFE_AFTER_MS = 5000;
/** The most memory the engine's threads share, in MiB. */
const MEMORY_MAX_MIB = 512;
/** When the page measures the scene's memory: after the later stages have had time to build. */
const MEMORY_AFTER_MS = 20_000;
const root = document.documentElement;
const since = () => Math.round(performance.now());

export function boot() {
	const stageEl = document.querySelector<HTMLElement>('.stage')!;
	const walkEl = document.querySelector<HTMLElement>('.walk')!;
	const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
	const reducedMotion = () => reducedQuery.matches || store.get('sessionStorage', REDUCED_KEY) === '1';
	root.classList.toggle('reduce-motion', reducedMotion());

	const params = new URLSearchParams(location.search);
	const mode = createMode({ reducedMotion });
	const scheme = params.get('scheme');
	if (scheme === 'light' || scheme === 'dark') mode.set(scheme === 'light' ? 'day' : 'night');
	mountModeSwitch(mode);

	const walk = createWalk(walkEl, BEATS);
	const pose = createPose(BEATS.length);
	const report: SiteReport = {
		posterShown: null,
		engineStarted: null,
		firstFrame: null,
		canvasShown: null,
		sceneOff: null,
		errors: [],
		scene: null,
		load: null,
		memoryMiB: null,
		stages: {},
		park: [],
	};
	const status: SiteStatus = { state: 'loading', report, mode, reducedMotion, stops: BEATS.map((b) => b.key) };
	window.__site = status;

	const poster = stageEl.querySelector<HTMLImageElement>('.poster');
	const notePoster = () => (report.posterShown ??= since());
	if (poster?.complete) notePoster();
	else poster?.addEventListener('load', notePoster, { once: true });

	// The poster shows the stop that the scroll is on, while the canvas has not taken over and when
	// the scene gives way to the posters. The visitor sees the matching picture from the first paint.
	let posterKey = '';
	function updatePoster() {
		if (!poster || root.classList.contains('is-ready') || root.classList.contains('scene-off')) return;
		let best = 0;
		for (let i = 1; i < pose.presence.length; i++) if (pose.presence[i]! > pose.presence[best]!) best = i;
		const shape = innerWidth < 720 ? 'phone' : 'wide';
		const key = `${BEATS[best]!.key}-${shape}-${mode.target}`;
		if (key === posterKey) return;
		posterKey = key;
		poster.src = `/posters/${key}.webp`;
	}

	// ---- The scene's start, and every way it falls back to the poster -------------------------
	let engine: Engine | null = null;
	let canvasEl: HTMLCanvasElement | null = null;
	let starting = false;
	let stopped = false;
	let firstFrame = false;
	let placed = false;
	const overlays: Overlay[] = [];

	function fallBack(reason: SceneOffReason) {
		if (report.sceneOff) return;
		report.sceneOff = reason;
		status.state = 'static';
		root.classList.remove('is-ready');
		// A slow scene keeps the scroll story and its stage, where the poster follows the stops. The
		// other reasons replace the story with the static page.
		root.classList.add(reason === 'too-slow' ? 'poster-only' : 'scene-off');
	}
	/** A scene that cannot hold the lowest tier's frame rate gives way to the posters. */
	function showPosters() {
		if (report.sceneOff) return;
		fallBack('too-slow');
		stopped = true;
		const running = engine;
		engine = null;
		firstFrame = false;
		placed = false;
		void running?.destroy({ release: true });
		canvasEl?.remove();
		canvasEl = null;
		updatePoster();
	}
	function reveal() {
		if (!firstFrame || !placed || root.classList.contains('is-ready')) return;
		root.classList.add('is-ready');
		report.canvasShown = since();
		status.state = 'ready';
	}

	const headOff = window.__sceneOff;
	if (headOff) fallBack(headOff);

	const env: OverlayEnv = {
		engine: () => engine,
		stage: stageEl,
		mode,
		reducedMotion,
		send: (name, type, data) => engine?.postToSketch('stage', { name, type, data }),
	};

	async function start() {
		if (starting || headOff || stopped) return;
		starting = true;
		store.set('localStorage', CRASH_KEY, String(Date.now()));
		const canvas = document.createElement('canvas');
		canvasEl = canvas;
		canvas.className = 'scene-canvas';
		canvas.setAttribute('aria-hidden', 'true');
		stageEl.prepend(canvas);
		try {
			const { createEngine } = await import('@null3d/engine');
			report.engineStarted = since();
			// The stop and the mode that the address names reach the sketch before its first frame, so a
			// held frame needs no easing and a poster shows its stop at once.
			const startAt = params.get('stop');
			const sketchData: StartData = { stop: startAt && startAt in STOP ? startAt : null, day: mode.target === 'day' };
			engine = await createEngine({
				canvas,
				sketch: new URL('../scene/sketch.ts', import.meta.url),
				sketchData,
				onSketchMessage: onMessage,
				// The scene holds about a quarter of this at its heaviest. A smaller reservation leaves a
				// phone room for the next start while the browser still holds an earlier page's memory.
				memory: { maximumMiB: MEMORY_MAX_MIB },
				onSketchError: (error) => report.errors.push(String(error.message ?? error)),
			});
		} catch (error) {
			store.remove('localStorage', CRASH_KEY);
			const code = (error as Partial<EngineError>).code;
			report.errors.push(String(code ?? error));
			canvas.remove();
			fallBack(code ? 'unsupported' : 'start-failed');
			return;
		}
		const running = engine;
		// The scene's sounds start on the visitor's first click, tap or key, and load their files then.
		void import('@null3d/sound/page').then(({ connectSound }) => connectSound(running, { startOnInput: true }));
		running.onFailure((error) => {
			report.errors.push(error.code);
			fallBack('failed');
		});
		sendBeats();
		sendView(true);
		// `?poster` keeps every frame at the preset's full settings, for the poster script's stills.
		if (params.has('poster')) running.postToSketch('poster');
		if (overlays.length === 0) for (const make of OVERLAYS) overlays.push(make(env));
		try {
			await running.firstFrame;
		} catch {
			store.remove('localStorage', CRASH_KEY);
			return; // onFailure keeps the poster
		}
		firstFrame = true;
		report.firstFrame = since();
		reveal();
		setTimeout(() => store.remove('localStorage', CRASH_KEY), SAFE_AFTER_MS);
		running
			.measure(1)
			.then((m) => {
				report.load = m.load as unknown as Record<string, unknown>;
			})
			.catch(() => {});
		// The memory the scene holds once its later stages have built, for the device tests.
		setTimeout(() => {
			if (engine !== running) return;
			running
				.measure(1)
				.then((m) => {
					if (m.memory.wasmBytes !== null) report.memoryMiB = Math.round(m.memory.wasmBytes / 2 ** 20);
				})
				.catch(() => {});
		}, MEMORY_AFTER_MS);
	}

	// A page that goes away, or into the browser's back/forward cache, stops its engine and lets
	// the browser free the engine's memory at once. Safari can otherwise hold that memory for many
	// seconds, and a reload of the page then waits for it before its engine can start. A page that
	// the browser brings back starts its engine again, with the poster showing meanwhile.
	function stopEngine() {
		store.remove('localStorage', CRASH_KEY);
		const running = engine;
		engine = null;
		starting = false;
		firstFrame = false;
		placed = false;
		root.classList.remove('is-ready');
		status.state = 'loading';
		void running?.destroy({ release: true });
		canvasEl?.remove();
		canvasEl = null;
	}
	addEventListener('pagehide', stopEngine);
	addEventListener('pageshow', (e) => {
		if (e.persisted && onHome && !headOff) void start();
	});

	function onMessage(type: string, data: unknown) {
		if (type === 'placed') {
			placed = true;
			reveal();
		} else if (type === 'info') report.scene = data as SceneInfo;
		else if (type === 'stage') report.stages[String(data)] = since();
		else if (type === 'park') report.park.push((data as { key: string }).key);
		else if (type === 'slow') showPosters();
		else if (type === 'error') {
			report.errors.push(String(data));
			console.error(`[null3d site] ${String(data)}`);
		}
		for (const o of overlays) o.message?.(type, data);
	}

	// ---- The view: scroll, drag and the colour mode ----------------------------------------------
	const view = new Float32Array(VIEW.length);
	const sent = new Float32Array(VIEW.length).fill(Number.NaN);
	function sendView(force = false) {
		if (!engine) return;
		let changed = force;
		for (let i = 0; i < VIEW.length; i++) if (Math.abs(view[i] - sent[i]) > 1e-5 || Number.isNaN(sent[i])) changed = true;
		if (!changed) return;
		sent.set(view);
		engine.postToSketch('view', view.slice());
	}
	function sendBeats() {
		engine?.postToSketch('beats', Float32Array.from(walk.us));
	}

	const orbit = createOrbit(stageEl, {
		enabled: () => status.state !== 'static',
		onTap(x, y) {
			const canvas = stageEl.querySelector('canvas');
			if (!engine || !canvas) return;
			const r = canvas.getBoundingClientRect();
			engine.postToSketch('tap', Float32Array.of(x - r.left, y - r.top));
		},
	});

	let last = performance.now();
	let onHome = true;
	let onScreen = true;
	function frame(now: number) {
		requestAnimationFrame(frame);
		const dt = Math.min((now - last) / 1000, 0.1);
		last = now;
		const before = view[VIEW.u];
		view[VIEW.u] = walk.readScroll();
		orbit.update(reducedMotion() ? 0 : dt, view[VIEW.u] - before);
		view[VIEW.yaw] = orbit.state.yaw;
		view[VIEW.pitch] = orbit.state.pitch;
		view[VIEW.day] = mode.target === 'day' ? 1 : 0;
		mode.step(dt);
		sendView();
		walk.pose(view[VIEW.u], pose);
		updatePoster();
		for (const o of overlays) o.update(pose.presence, view[VIEW.u], now);
	}

	const setPaused = () => engine?.setPaused(!onHome || !onScreen);
	new IntersectionObserver((entries) => {
		onScreen = entries[entries.length - 1].isIntersecting;
		setPaused();
	}).observe(stageEl);
	new ResizeObserver(() => {
		walk.readBeats();
		sendBeats();
	}).observe(walkEl);

	// ---- Views ----------------------------------------------------------------------------------
	const router = createRouter({
		reducedMotion,
		onRoute(next) {
			onHome = next === 'home';
			if (onHome) {
				walk.readBeats();
				void start();
			}
			setPaused();
		},
	});
	router.start();
	walk.readBeats();
	walk.pose(view[VIEW.u], pose);
	updatePoster();

	// `?stop=<key>` opens the page at a stop, for the poster and screenshot scripts.
	const stop = params.get('stop');
	if (stop && stop in STOP) {
		const span = Math.max(1, walkEl.offsetHeight - innerHeight);
		scrollTo(0, walkEl.offsetTop + walk.us[STOP[stop]] * span);
	}

	// A visitor who asks to save data keeps the poster.
	if (!headOff && (navigator.connection?.saveData ?? false)) fallBack('save-data');
	else if (router.route === 'home') void start();
	requestAnimationFrame(frame);
}
