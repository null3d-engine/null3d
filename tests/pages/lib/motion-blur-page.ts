// What the pages that watch motion blur live share: the start of its scene, and a read of the picture
// that the canvas shows.
import { createEngine, type Engine } from '@null3d/engine';

export interface BlurPage {
	engine: Engine;
	canvas: HTMLCanvasElement;
	/** Waits for the next display frame. */
	frame(): Promise<unknown>;
	/** The canvas's pixels, or those of a part of it. */
	read(x?: number, y?: number, width?: number, height?: number): Uint8ClampedArray;
}

/** Starts the motion blur scene with `search` as its address's query, and waits for its blur. */
export async function startBlurPage(search: string): Promise<BlurPage> {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('../sketches/motion-blur-sketch.ts', import.meta.url);
	sketch.search = search;
	let settled = () => {};
	const blurs = new Promise<void>((resolve) => {
		settled = resolve;
	});
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		onSketchMessage: (name) => {
			if (name === 'settled') settled();
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	engine.postToSketch('blur');
	await blurs;
	const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('the browser has no 2D canvas');
	return {
		engine,
		canvas,
		frame: () => new Promise((resolve) => requestAnimationFrame(resolve)),
		read(x = 0, y = 0, width = canvas.width, height = canvas.height) {
			context.canvas.width = width;
			context.canvas.height = height;
			context.drawImage(canvas, -x, -y);
			return context.getImageData(0, 0, width, height).data;
		},
	};
}

/** The mean difference of two pictures of one size, in levels of a channel. */
export function meanChange(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let sum = 0;
	for (let at = 0; at < a.length; at++) sum += Math.abs((a[at] ?? 0) - (b[at] ?? 0));
	return sum / a.length;
}
