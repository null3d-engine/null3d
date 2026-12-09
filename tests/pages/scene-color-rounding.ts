// Starts the engine with the ramp sketch (sketches/scene-color-rounding-sketch.ts) and reads a
// still frame back. The scene shaders write the packed small float format where the device draws
// HDR color into it, and dither its steps; tests/image/scene-color-rounding.spec.ts compares the
// frame's columns at each path's default scene color with the same page at 16-bit floats.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

run('scene-color-rounding', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/scene-color-rounding-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.texturesResident;
	// A frame that repeats the one before within rounding: the ramp is still.
	let frame = await engine.captureFrame();
	const until = performance.now() + 120_000;
	while (performance.now() < until) {
		const next = await engine.captureFrame();
		let moved = 0;
		for (let at = 0; at < next.pixels.length; at++)
			moved = Math.max(moved, Math.abs((next.pixels[at] as number) - (frame.pixels[at] as number)));
		frame = next;
		if (moved <= 1) break;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	await engine.destroy();
	const capabilities = engine.capabilities;
	return {
		tier: capabilities.tier,
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
		// How the device writes the packed format, which says whether a dither measured it.
		sceneColorRounding: capabilities.sceneColorRounding,
		failures,
	};
});
