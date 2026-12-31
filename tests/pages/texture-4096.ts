// Starts the engine live with the 4096 texture sketch, waits until its texels are on the GPU, and
// reads one frame back. The checker's dark and light cells must both fill a share of the middle
// row, with a sharp step between them: a texture that the engine downscaled to 2048 would show one
// gray tone there, because its 2048 level averages each pair of cells.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

interface Ready {
	texture: {
		width: number;
		height: number;
		format: string;
		colorSpace: string;
		bytes: number;
	};
	uploadFrames: number;
	maxSize: number;
	memoryBytes: number;
}

run('texture-4096', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		// The medium preset keeps a frame's upload budget below the texture, so the upload takes frames.
		preset: 'medium',
		sketch: new URL('./sketches/texture-4096-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		// FXAA would soften the step between two cells, which are two pixels wide.
		antialias: 'msaa',
	});
	const ready = await new Promise<Ready>((resolve) =>
		engine.onSketchMessage((name, data) => {
			if (name === 'ready') resolve(data as Ready);
		}),
	);
	const { width, height, pixels } = await engine.captureFrame();
	// The middle row of the frame: dark cells, light cells, and the largest step between neighbors.
	let dark = 0;
	let light = 0;
	let maxStep = 0;
	let transitions = 0;
	let wasHigh = false;
	let seen = false;
	let previous = -1;
	const row = height >> 1;
	for (let x = 0; x < width; x++) {
		const value = pixels[(row * width + x) * 4] as number;
		if (value < 64) dark++;
		else if (value > 160) light++;
		if (previous >= 0) maxStep = Math.max(maxStep, Math.abs(value - previous));
		previous = value;
		const high = value > 80;
		if (seen && high !== wasHigh) transitions++;
		wasHigh = high;
		seen = true;
	}
	const mode = engine.mode;
	const features = engine.capabilities.features;
	await engine.destroy();
	return {
		mode,
		features,
		...ready,
		draw: { width, height, dark, light, maxStep, transitions },
	};
});
