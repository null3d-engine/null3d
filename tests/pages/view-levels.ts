// Runs the sketch whose mirror picks levels of detail in its own pixels
// (sketches/view-levels-sketch.ts), and counts the triangles that the frames draw without the mirror
// and with it at each scale. `?case=cards` draws crowns of leaf cards in place of bumpy grids, and `?case=lamps` far balls.
// `?size=WxH` draws on a canvas of that size, 640x360 unless it is given, and `?instances=N`
// stands N copies in the scene.
import { createEngine, type Engine, type FrameMetrics } from '@null3d/engine';
import { measureUntil } from './lib/measure';
import { progress, run } from './lib/result';

/** The mirror's scales, with 0 for no mirror. */
const SCALES = [0, 1, 0.5, 0.25];
/** Frames that a view draws before the page reads it, which covers a late count of the GPU's. */
const SETTLE_FRAMES = 24;
/** How many times a measurement may double while it holds too few frames. */
const DOUBLINGS = 6;

/** The median triangles of a frame, once enough frames have passed for a count to be of this view. */
async function settled(engine: Engine): Promise<number> {
	let drawn = 0;
	let triangles = 0;
	await measureUntil(
		engine,
		0.5,
		DOUBLINGS,
		(stats: FrameMetrics) => {
			drawn += stats.triangles.count;
			if (stats.triangles.count > 0) triangles = stats.triangles.median;
		},
		() => drawn >= SETTLE_FRAMES,
	);
	return triangles;
}

run('view-levels', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const params = new URLSearchParams(location.search);
	const size = params.get('size')?.split('x').map(Number);
	if (size) {
		canvas.style.width = `${size[0]}px`;
		canvas.style.height = `${size[1]}px`;
	}
	const sketch = new URL('./sketches/view-levels-sketch.ts', import.meta.url);
	const scene = params.get('case');
	if (scene) {
		const instances = params.get('instances');
		sketch.search = `?case=${scene}${instances ? `&instances=${instances}` : ''}`;
	}
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		preset: 'low',
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const waiting = new Map<string, (data: unknown) => void>();
	let failed = (_: Error) => {};
	const said = (wanted: string) =>
		new Promise<unknown>((resolve, reject) => {
			waiting.set(wanted, resolve);
			failed = reject;
		});
	// A listener hears the messages that came before it at once, so the wait comes first.
	const ready = said('ready');
	engine.onSketchMessage((name, data) => {
		if (name === 'failed') failed(new Error(String(data)));
		waiting.get(name)?.(data);
	});
	const levels = await ready;
	progress(`${levels} levels planned`);
	const triangles: Record<string, number> = {};
	for (const scale of SCALES) {
		const moved = said('moved');
		engine.postToSketch('scale', scale);
		await moved;
		triangles[scale] = await settled(engine);
		progress(`${triangles[scale]} triangles with the mirror at ${scale}`);
	}
	const tier = engine.capabilities.tier;
	await engine.destroy();
	return { tier, levels, triangles };
});
