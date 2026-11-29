// Measures the temporal resolve on a pinned camera drag. ?mode=motion draws the drag and reports the
// mean difference between frames that follow one another, before and after the resolve, and how far
// the first still frame is from the settled one. ?mode=still holds the camera and reports a hash of
// the frame, which two runs must match. ?taa=0 runs without the resolve. The page draws at the rate
// that ?fps= names, so the sketch's frames, and the resolve's offsets, follow a fixed sequence.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
const MODE = params.get('mode') ?? 'motion';
const ON = params.get('taa') !== '0';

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

/** The floor's region of the frame, as shares of its width and height. */
const FLOOR = [0.2, 0.8, 0.4, 0.85] as const;

/** The mean distance of two frames' luma over a region, in 8-bit levels. */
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
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const heard: number[] = [];
	const sketch = new URL('./sketches/taa-motion-sketch.ts', import.meta.url);
	sketch.search = `?taa=${ON ? '1' : '0'}${MODE === 'still' ? '&still=1' : ''}`;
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
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const deadline = performance.now() + 120_000;
	/** Waits until the sketch has drawn frame `frame`. */
	const waitFrame = async (frame: number): Promise<void> => {
		while ((heard.at(-1) ?? 0) < frame) {
			if (performance.now() > deadline) throw new Error(`the sketch never reached frame ${frame}`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	/** Captures the frame the sketch published at `frame`, and its luma. */
	const shot = async (frame: number) => {
		await waitFrame(frame);
		const frame0 = await engine.captureFrame();
		return { frame: frame0.frame, luma: luma(frame0.pixels), pixels: frame0.pixels };
	};
	if (MODE === 'still') {
		const first = await shot(60);
		const second = await shot(70);
		await engine.destroy();
		return {
			mode: MODE,
			taa: ON,
			firstFrame: first.frame,
			secondFrame: second.frame,
			firstHash: hash(first.pixels),
			secondHash: hash(second.pixels),
			stillChange: distance(first.luma, second.luma),
		};
	}
	// The drag runs from frame 6 to 26, so each frame of it holds a different camera angle.
	const frames: { frame: number; luma: Float32Array }[] = [];
	for (let frame = 6; frame <= 26; frame++) frames.push(await shot(frame));
	const still1 = await shot(30);
	const still2 = await shot(40);
	await engine.destroy();
	let total = 0;
	let pairs = 0;
	for (let i = 1; i < frames.length; i++) {
		const prev = frames[i - 1] as { frame: number; luma: Float32Array };
		const next = frames[i] as { frame: number; luma: Float32Array };
		if (next.frame !== prev.frame + 1) continue;
		total += distance(prev.luma, next.luma);
		pairs++;
	}
	return {
		mode: MODE,
		taa: ON,
		pairs,
		motion: total / pairs,
		ghost: distance(still1.luma, still2.luma),
		stillFrames: [still1.frame, still2.frame],
	};
});
