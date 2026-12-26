// Puts a pane of glass in front of a wall during play, on the GPU path that the switches ask for,
// and captures frames back to back across the change. In compatibility mode the engine starts on
// the 8-bit path for MSAA, and the glass moves it to HDR color with FXAA: new targets and
// pipelines. The page reports the middle pixel of the wall before the change, of each capture
// across it with the sketch frame that the capture drew, and of a capture once the glass's
// pipelines are built, with the anti-aliasing that the frames drew with before the change and after it.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The captures across the change: enough to cover the frames that the restart holds. */
const CAPTURES = 16;

run('glass-switch', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/glass-switch-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const middle = (capture: { width: number; height: number; pixels: Uint8Array }) => {
		const at = (Math.floor(capture.height / 2) * capture.width + Math.floor(capture.width / 2)) * 4;
		return [...capture.pixels.subarray(at, at + 3)];
	};
	const wall = middle(await engine.captureFrame());
	const before = engine.quality.antialias;
	const settled = new Promise<{ frame: number }>((resolve) => {
		const off = engine.onSketchMessage((name, data) => {
			if (name !== 'settled') return;
			off();
			resolve(data as { frame: number });
		});
	});
	engine.postToSketch('glass', null);
	const across: { frame: number; pixel: number[] }[] = [];
	for (let k = 0; k < CAPTURES; k++) {
		const capture = await engine.captureFrame();
		across.push({ frame: capture.frame, pixel: middle(capture) });
	}
	const { frame: made } = await settled;
	const glass = middle(await engine.captureFrame());
	const after = engine.quality.antialias;
	await engine.destroy();
	return { tier: engine.capabilities.tier, before, after, wall, made, across, glass, failures };
});
