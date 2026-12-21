// Draws one scene in the light of an environment made from pixels, from an OpenEXR file that holds
// the same pixels, and from the pixels mirrored, and compares the frames that the engine reads
// back (sketches/environment-data-sketch.ts). The sketch starts every environment without waiting
// for it, so the page asks for the first one only once the scene has settled, which must be after
// all of them are ready.
import { createEngine } from '@null3d/engine';
import { difference, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/**
 * The sketch's frames in a new environment before a capture. The sketch runs at most a frame or two
 * ahead of the thread that draws, so a frame that shows the environment has then been drawn.
 */
const FRAMES = 5;
/** The longest that an environment may take to show. A software GPU makes the maps in seconds. */
const SHOW_LIMIT_MS = 60_000;

run('environment-data', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/environment-data-sketch.ts', import.meta.url),
		preset: 'low',
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	let shown = '';
	let frames = 0;
	engine.onSketchMessage((name, data) => {
		if (name === 'refused') failures.push(data as string);
		if (name !== 'frame') return;
		frames = data === shown ? frames + 1 : 1;
		shown = data as string;
	});
	await engine.settled;
	const capture = async (name: string): Promise<Frame> => {
		engine.postToSketch('show', name);
		const started = performance.now();
		while (shown !== name || frames < FRAMES) {
			if (failures.length > 0) throw new Error(failures.join(' | '));
			if (performance.now() - started > SHOW_LIMIT_MS)
				throw new Error(`no frame showed the environment '${name}'`);
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
		return engine.captureFrame();
	};
	const file = await capture('file');
	const pixels = await capture('pixels');
	const four = await capture('four');
	const mirrored = await capture('mirrored');
	const { tier } = engine.capabilities;
	const { mode } = engine;
	await engine.destroy();
	return {
		tier,
		mode,
		failures,
		pixels: difference(pixels, file),
		four: difference(four, file),
		mirrored: difference(mirrored, file),
	};
});
