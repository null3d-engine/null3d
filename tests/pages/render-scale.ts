// Starts the engine with the render scale sketch in the mode and on the GPU path that the switches
// ask for, at Medium, which every GPU path takes. Once the scene settles, it measures play at the
// start's render scale, then measures again while the sketch fixes a new render scale in each of
// several frames in a row, and once more after a new canvas size, which makes new targets. It
// reports the GPU objects that each measurement made, and the scale that each of the scaled frames
// drew at. ?bloom draws with bloom.
import { createEngine } from '@null3d/engine';
import { SCALES } from './lib/render-scale';
import { run } from './lib/result';

/** How long each measurement runs. */
const SECONDS = 0.5;
/**
 * How long the page waits for a resized canvas to show its new targets. A loaded software GPU can
 * take several seconds over a frame, so a window after the resize often holds none: the page
 * measures on until a window counts the new targets or this time has passed, so the check reads the
 * resize rather than the machine's pace.
 */
const RESIZE_SECONDS = 4;

run('render-scale', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/render-scale-sketch.ts', import.meta.url);
	if (new URL(location.href).searchParams.has('bloom')) sketch.search = '?bloom';
	const engine = await createEngine({
		canvas,
		sketch,
		// A named preset skips the preset check, whose choice follows the machine's speed. A fast
		// desktop ends at Ultra, whose render scale never leaves the whole canvas in play, so its
		// first lower scale makes the upscale's objects.
		preset: 'medium',
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.settled;
	const steady = await engine.measure(SECONDS);
	const drawn = new Promise<number[]>((resolve) => {
		const off = engine.onSketchMessage((name, data) => {
			if (name !== 'drawn') return;
			off();
			resolve(data as number[]);
		});
	});
	const scaling = engine.measure(SECONDS * 2);
	engine.postToSketch('scales', SCALES);
	const scales = await drawn;
	const scaled = await scaling;
	// A measurement counts only the records written after it opens, so a frame that lands between
	// two windows in a row counts in neither. Two chains of windows run half a window apart. Each
	// chain opens its next window in the task that closes the one before, so the other chain's window
	// is open all through that step.
	const deadline = performance.now() + RESIZE_SECONDS * 1000;
	let resizedGpuObjects = 0;
	const chain = async () => {
		while (resizedGpuObjects === 0 && performance.now() < deadline) {
			const figures = await engine.measure(SECONDS);
			resizedGpuObjects = Math.max(resizedGpuObjects, figures.gpuObjects);
		}
	};
	const first = chain();
	canvas.style.width = '400px';
	await new Promise((resolve) => setTimeout(resolve, (SECONDS * 1000) / 2));
	await Promise.all([first, chain()]);
	await engine.destroy();
	return {
		mode: engine.mode,
		tier: engine.capabilities.tier,
		steadyGpuObjects: steady.gpuObjects,
		scaledGpuObjects: scaled.gpuObjects,
		scaledPipelines: scaled.pipelines,
		resizedGpuObjects,
		scales,
		failures,
	};
});
