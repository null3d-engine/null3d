// Measures the temporal resolve on a pinned camera drag. ?mode=motion pins the camera at each drag
// step and captures the frame after it, so a slow software GPU cannot skip a step: every pair is one
// step apart. It reports the mean difference between steps, before and after the resolve, and how
// far the first still frame is from the settled one. ?mode=still holds the camera and reports a hash
// of the frame, which two runs must match, and the settled view's luma over one cycle of the
// resolve's jitter. ?taa=0 runs without the resolve. ?pitch=1 drags the camera's tilt in place of
// its heading, and ?scale= sets the render scale.
import { createEngine } from '@null3d/engine';
import {
	JITTER_CYCLE,
	nextSettleAsk,
	recordSettle,
	settleComplete,
	settleNote,
	startSettle,
} from '../lib/taa-settle';
import { progress, run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
const MODE = params.get('mode') ?? 'motion';
const ON = params.get('taa') !== '0';

/** The time the page allows itself, which ends before the spec stops waiting for its result. */
const PAGE_WAIT_MS = 110_000;

/** The floor's region of the frame, as shares of its width and height. */
const FLOOR = [0.2, 0.8, 0.4, 0.85] as const;

/** The mean luma of a frame, in 8-bit levels. */
function luma(pixels: Uint8Array): Float32Array {
	const values = new Float32Array(pixels.length / 4);
	for (let i = 0, at = 0; i < values.length; i++, at += 4)
		values[i] =
			0.2126 * (pixels[at] as number) +
			0.7152 * (pixels[at + 1] as number) +
			0.0722 * (pixels[at + 2] as number);
	return values;
}

/** The mean distance of two frames' luma over the floor's region, in 8-bit levels. */
function distance(a: Float32Array, b: Float32Array): number {
	const width = 480;
	const [left, right, top, bottom] = FLOOR;
	const x0 = Math.floor(left * width);
	const x1 = Math.floor(right * width);
	const y0 = Math.floor(top * 270);
	const y1 = Math.floor(bottom * 270);
	let sum = 0;
	let count = 0;
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			const at = y * width + x;
			sum += Math.abs((a[at] as number) - (b[at] as number));
			count++;
		}
	return sum / count;
}

/** A 32-bit FNV-1a hash of a frame's bytes, as eight hex digits. */
function hash(pixels: Uint8Array): string {
	let value = 0x811c9dc5;
	for (const byte of pixels) value = Math.imul(value ^ byte, 0x01000193) >>> 0;
	return value.toString(16).padStart(8, '0');
}

run('taa-motion', async () => {
	const deadline = performance.now() + PAGE_WAIT_MS;
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const heard: number[] = [];
	const applied: number[] = [];
	const sketch = new URL('./sketches/taa-motion-sketch.ts', import.meta.url);
	sketch.search = `?taa=${ON ? '1' : '0'}${MODE === 'still' ? '&still=1' : ''}`;
	if (params.has('pitch')) sketch.searchParams.set('pitch', '1');
	const scale = params.get('scale');
	if (scale) sketch.searchParams.set('scale', scale);
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		preset: 'high',
		antialias: 'none',
		// The resolve's shaders load before the first frame, so every run starts it on the same frame.
		preload: ON ? ['taa'] : [],
		onSketchMessage(name, data) {
			if (name === 'frame') heard.push(data as number);
			else if (name === 'applied') applied.push(data as number);
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	/** Waits until the sketch has drawn frame `frame`. */
	const waitFrame = async (frame: number): Promise<void> => {
		while ((heard.at(-1) ?? 0) < frame) {
			if (performance.now() > deadline) throw new Error(`the sketch never reached frame ${frame}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	/** Waits until the sketch has applied drag step `step`. */
	const waitStep = async (step: number): Promise<void> => {
		while (!applied.includes(step)) {
			if (performance.now() > deadline) throw new Error(`the sketch never applied step ${step}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	/** Captures the sketch's latest frame, and its luma. */
	const capture = async () => {
		const frame = await engine.captureFrame();
		return { frame: frame.frame, luma: luma(frame.pixels), pixels: frame.pixels };
	};
	/** Captures the frame the sketch published at `frame`. */
	const shot = async (frame: number) => {
		await waitFrame(frame);
		return capture();
	};
	if (MODE === 'still') {
		const first = await shot(60);
		const second = await shot(70);
		// Each frame of a still view holds its own jitter offset, so the mean of one frame for each
		// offset gives the settled view. A slow machine draws some frames and skips others, so each
		// capture asks for a frame after the frames already drawn, whose offset is still missing:
		// the sketch must reach that frame, so the moment of the capture no longer chooses the
		// offset. The predicted lead repeats the pattern of the leads before it, so a lead that
		// changes between captures still aims at a missing offset.
		const view = startSettle(second.frame);
		const settled = new Float32Array(second.luma.length);
		/** Adds one captured frame's luma to the mean over the jitter cycle. */
		const addLuma = (luma: Float32Array) => {
			for (let i = 0; i < settled.length; i++)
				settled[i] = (settled[i] as number) + (luma[i] as number) / JITTER_CYCLE;
		};
		addLuma(second.luma);
		while (!settleComplete(view)) {
			if (performance.now() > deadline)
				throw new Error(`taa settle stopped: ${settleNote(view)}: the page's time limit passed`);
			const asked = nextSettleAsk(view, heard.at(-1));
			progress(`taa settle: asking ${settleNote(view, asked)}`);
			let next: { frame: number; luma: Float32Array; pixels: Uint8Array };
			try {
				next = await shot(asked);
			} catch (error) {
				throw new Error(
					`taa settle stopped: ${settleNote(view, asked)}: ${(error as Error).message}`,
				);
			}
			if (recordSettle(view, asked, next.frame)) addLuma(next.luma);
			progress(`taa settle: ${settleNote(view, asked)}`);
		}
		await engine.destroy();
		return {
			mode: MODE,
			taa: ON,
			firstFrame: first.frame,
			secondFrame: second.frame,
			firstHash: hash(first.pixels),
			secondHash: hash(second.pixels),
			stillChange: distance(first.luma, second.luma),
			settled: toBase64(new Uint8Array(settled.buffer)),
		};
	}
	// Each step pins the camera, and the capture draws a frame published after it, so the steps
	// pair one for one whatever the machine's speed.
	const frames: { luma: Float32Array }[] = [];
	for (let step = 0; step <= 20; step++) {
		engine.postToSketch('step', step);
		await waitStep(step);
		await waitFrame((heard.at(-1) ?? 0) + 1);
		frames.push(await capture());
	}
	// The camera holds at the last step, so the resolve's history catches up or leaves a trail.
	await waitFrame((heard.at(-1) ?? 0) + 8);
	const still1 = await capture();
	await waitFrame((heard.at(-1) ?? 0) + 8);
	const still2 = await capture();
	await engine.destroy();
	let total = 0;
	for (let i = 1; i < frames.length; i++)
		total += distance(
			(frames[i - 1] as { luma: Float32Array }).luma,
			(frames[i] as { luma: Float32Array }).luma,
		);
	const pairs = frames.length - 1;
	return {
		mode: MODE,
		taa: ON,
		pairs,
		motion: total / pairs,
		ghost: distance(still1.luma, still2.luma),
		stillFrames: [still1.frame, still2.frame],
	};
});
