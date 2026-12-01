// Turns a batch's culling off and on in turn, in every frame of play, and records what each drawn
// frame shows. The batch's rows sit behind the camera, and a vertex offset draws them in front of
// it, so a frame shows the rows exactly while culling leaves them in. Each frame also gives the
// background a color of its own, green while culling is off and blue while it is on, and that color
// travels in the same frame's list as the culling. The picture therefore names its own frame's
// culling, and the capture reports the frame it drew, so the marker and the number agree.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The shares of a frame's pixels that are the marker's green, its blue, and the batch's red. */
function figures(pixels: Uint8Array) {
	let green = 0;
	let blue = 0;
	let red = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		const r = pixels[i] ?? 0;
		const g = pixels[i + 1] ?? 0;
		const b = pixels[i + 2] ?? 0;
		if (g > 128 && g > r + 64 && g > b + 64) green++;
		else if (b > 128 && b > r + 64 && b > g + 64) blue++;
		if (r > 128 && g < 100 && b < 100) red++;
	}
	const total = pixels.length / 4;
	return { green: green / total, blue: blue / total, red: red / total };
}

run('batch-uncull', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/batch-uncull-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	await engine.firstFrame;
	// Before the sketch changes culling, the rows lie behind the camera and draw nothing.
	const before = figures((await engine.captureFrame()).pixels);
	const started = new Promise<void>((resolve) => {
		const off = engine.onSketchMessage((name) => {
			if (name !== 'started') return;
			off();
			resolve();
		});
	});
	engine.postToSketch('start');
	await started;
	// Each capture is a drawn frame, marked by its own background. A capture that replays a frame
	// before the sketch began holds no marker and is left out.
	const frames: ({ frame: number } & ReturnType<typeof figures>)[] = [];
	const marked = (share: number) => share > 0.5;
	const enough = () =>
		frames.filter((frame) => marked(frame.green)).length >= 3 &&
		frames.filter((frame) => marked(frame.blue)).length >= 3;
	const deadline = performance.now() + 15_000;
	while (performance.now() < deadline && !enough()) {
		const capture = await engine.captureFrame();
		const frame = figures(capture.pixels);
		if (marked(frame.green) || marked(frame.blue)) frames.push({ frame: capture.frame, ...frame });
	}
	const capabilities = engine.capabilities;
	await engine.destroy();
	return { capabilities, before, frames, failures };
});
