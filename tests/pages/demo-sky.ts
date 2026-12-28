// Starts a demo of examples/ live, as the examples page starts it, with the engine's frames that
// only load while textures upload, and publishes a frame of the scene once it draws. ?demo= names
// the demo and ?mood= the mood that its sketch starts in. The page waits for the first frame and
// then for a few more frames that draw, ?frames= of them, or with ?settled for the scene to settle
// as the demo's loading card does. The engine's own ?gpu= switch picks the GPU path.
import { DEMOS } from '../../examples/demos';
import { startDemo } from '../../examples/lib/run';
import { progress, run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);

/** The frames that draw after the first frame before the capture. */
const FRAMES = Number(params.get('frames') ?? 4);
/** The length of each window that counts the frames. */
const WINDOW_SECONDS = 0.5;
/**
 * The longest window: a software GPU can take seconds over one frame, and a window that counts no
 * frame doubles until it holds one.
 */
const LONGEST_WINDOW_SECONDS = 10;

run('demo-sky', async () => {
	const name = params.get('demo');
	const demo = DEMOS.find((candidate) => candidate.name === name);
	if (!demo) throw new Error(`Add ?demo= with the name of a demo, not ${name}.`);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const size = params.get('size');
	if (size !== null) {
		const [width, height] = size.split('x');
		canvas.style.width = `${Number(width)}px`;
		canvas.style.height = `${Number(height)}px`;
	}
	// The sketch reads its mood from its own address, as a held frame's does.
	const sketch = new URL(demo.sketch);
	const mood = params.get('mood');
	if (mood) sketch.searchParams.set('mood', mood);
	const engine = await startDemo({ canvas, demo: { ...demo, sketch }, stats: false });
	await engine.firstFrame;
	progress('first frame');
	if (params.has('settled')) {
		await engine.settled;
		progress('settled');
	} else {
		// A frame that only loads draws nothing and is not counted, so the count is of drawn frames.
		let frames = 0;
		let window = WINDOW_SECONDS;
		while (frames < FRAMES) {
			const slice = await engine.measure(window);
			frames += slice.frames;
			if (slice.frames === 0) window = Math.min(window * 2, LONGEST_WINDOW_SECONDS);
		}
		progress(`${frames} frames`);
	}
	const frame = await engine.captureFrame();
	const { tier } = engine.capabilities;
	const { preset } = engine.mode;
	await engine.destroy();
	return {
		tier,
		preset,
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
	};
});
