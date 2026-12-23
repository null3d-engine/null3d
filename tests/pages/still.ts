// Starts the engine live with the anti-aliasing tests' edges scene, which holds still, on the GPU
// tier that the switches ask for, with the still-camera accumulation on (?still-camera=on). The view
// blends its frames and then rests: the thread that draws takes frames without drawing them, while
// the sketch keeps stepping. The page reports the frames until the view rested, then moves the box
// once and reports whether the next frames drew and whether the view rested again. With
// ?late-object the page first adds an object whose pipeline builds while the view accumulates, and
// reports how bright the object is in the resting view, then again after the box moved, when its
// pipeline had long been built: a view that blended frames drawn without the object leaves it
// fainter the first time. ?late-light does the same with the scene's first point light, whose
// compute pipelines build while the view accumulates on WebGPU, and compares the green channel of
// the resting view before and after the box moved and came back. With ?image it
// instead captures the converged frame of the resting view, for the image tests. With ?scale the
// sketch fixes the render scale at that value, and the page reports the share of the resting
// view's pixels that its bars and box light.
import { createEngine } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots, watchEngine } from './lib/engine-watch';
import { progress, run, toBase64 } from './lib/result';

/** Frames the thread that draws takes in a row without drawing, after which the view rests. */
const RESTING_FRAMES = 20;
/**
 * The longest wait for the view to rest, which the software GPU's slow frames need: a view takes
 * about 70 frames to settle, and a software renderer on a busy CI machine draws only a few in a
 * second.
 */
const REST_LIMIT_MS = 60_000;
/** The longest wait for a frame to draw after the scene changed. */
const DRAW_LIMIT_MS = 5000;
/** A channel above this value of 255 marks a pixel that the bars or the box light. */
const LIT_CHANNEL = 64;

/** A channel this far above the other two marks a pixel of the added green object. */
const GREEN_MARGIN = 32;

/** The sum of the green channel over the pixels of the added green object in the RGBA `pixels`. */
function greenSum(pixels: Uint8Array): number {
	let sum = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		const r = pixels[i] ?? 0;
		const g = pixels[i + 1] ?? 0;
		const b = pixels[i + 2] ?? 0;
		if (g > r + GREEN_MARGIN && g > b + GREEN_MARGIN) sum += g;
	}
	return sum;
}

/** The sum of the green channel over the RGBA `pixels`. */
function greenTotal(pixels: Uint8Array): number {
	let sum = 0;
	for (let i = 1; i < pixels.length; i += 4) sum += pixels[i] ?? 0;
	return sum;
}

/** The share of the RGBA `pixels` that the scene lights, from 0 to 1. */
function litShare(pixels: Uint8Array): number {
	let lit = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if (Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > LIT_CHANNEL) lit++;
	}
	return lit / (pixels.length / 4);
}

/** Frames taken and the time since the start of a wait, once the view rests. */
interface Rest {
	frames: number;
	ms: number;
}

/**
 * Waits until the thread that draws has taken `RESTING_FRAMES` frames in a row without drawing,
 * checking in each animation frame callback, and returns the frames it took until it last drew.
 * Gives `undefined` after `REST_LIMIT_MS`.
 */
function rest(slots: Int32Array): Promise<Rest | undefined> {
	const start = performance.now();
	const first = Atomics.load(slots, Slot.FramesTaken);
	let presented = Atomics.load(slots, Slot.FramePresented);
	let drewAt = first;
	return new Promise((resolve) => {
		const check = () => {
			const taken = Atomics.load(slots, Slot.FramesTaken);
			const shown = Atomics.load(slots, Slot.FramePresented);
			if (shown !== presented) {
				presented = shown;
				drewAt = taken;
			} else if (taken - drewAt >= RESTING_FRAMES) {
				resolve({ frames: drewAt - first, ms: performance.now() - start });
				return;
			}
			if (performance.now() - start > REST_LIMIT_MS) resolve(undefined);
			else requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
	});
}

/** Waits until the thread that draws presents a frame after `frame`; false after the limit. */
function drawsAfter(slots: Int32Array, frame: number): Promise<boolean> {
	const start = performance.now();
	return new Promise((resolve) => {
		const check = () => {
			if (Atomics.load(slots, Slot.FramePresented) !== frame) resolve(true);
			else if (performance.now() - start > DRAW_LIMIT_MS) resolve(false);
			else requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
	});
}

run('still', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const stopWatch = watchEngine();
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/edges-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		// The accumulation smooths the edges itself, and every tier then draws on the high dynamic
		// range path: compatibility mode with MSAA takes the 8-bit path, which never accumulates.
		antialias: 'none',
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const scale = new URLSearchParams(location.search).get('scale');
	if (scale !== null) engine.postToSketch('scale', Number(scale));
	const slots = engineSlots();
	if (!slots) throw new Error('the engine handed no control block to a worker');
	const first = await rest(slots);
	progress(first ? `rested after ${first.frames} frames` : 'did not rest');
	const reported = {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		rested: first !== undefined,
	};
	if (new URLSearchParams(location.search).has('image')) {
		const { width, height, pixels } = await engine.captureFrame();
		await engine.destroy();
		stopWatch();
		return { ...reported, width, height, pixels: toBase64(pixels) };
	}
	const lit = first ? litShare((await engine.captureFrame()).pixels) : undefined;
	const late = new URLSearchParams(location.search).has('late-object');
	let lateObject: number | undefined;
	if (late) {
		const shown = Atomics.load(slots, Slot.FramePresented);
		engine.postToSketch('add', null);
		const drew = await drawsAfter(slots, shown);
		const settled = await rest(slots);
		progress(settled ? 'rested with the added object' : 'did not rest with the added object');
		if (drew && settled) lateObject = greenSum((await engine.captureFrame()).pixels);
	}
	const lateLit = new URLSearchParams(location.search).has('late-light');
	let lateLight: number | undefined;
	let builtLight: number | undefined;
	if (lateLit) {
		const shown = Atomics.load(slots, Slot.FramePresented);
		engine.postToSketch('light', null);
		const drew = await drawsAfter(slots, shown);
		const settled = await rest(slots);
		progress(settled ? 'rested with the added light' : 'did not rest with the added light');
		if (drew && settled) lateLight = greenTotal((await engine.captureFrame()).pixels);
		// The box moves and comes back, so the view accumulates the same scene again, long after
		// the light's pipelines were built.
		for (const message of ['move', 'back']) {
			const before = Atomics.load(slots, Slot.FramePresented);
			engine.postToSketch(message, null);
			await drawsAfter(slots, before);
		}
		if (await rest(slots)) builtLight = greenTotal((await engine.captureFrame()).pixels);
	}
	const presented = Atomics.load(slots, Slot.FramePresented);
	engine.postToSketch('move', null);
	const drewAfterChange = await drawsAfter(slots, presented);
	const again = await rest(slots);
	const builtObject = late && again ? greenSum((await engine.captureFrame()).pixels) : undefined;
	await engine.destroy();
	stopWatch();
	return {
		...reported,
		restFrames: first?.frames,
		restMs: first?.ms,
		lit,
		drewAfterChange,
		restedAgain: again !== undefined,
		restAgainFrames: again?.frames,
		lateObject,
		builtObject,
		lateLight,
		builtLight,
	};
});
