// Starts the engine live with the clouds' grain scene (sketches/cloud-grain-sketch.ts) and lets
// the camera's cloud history settle: a still view averages its march over a fixed count of frames
// and then stops marching. The page captures the settled frame. `?clouds=off`, `?scale=`, `?sea` and
// `?layered` pass through to the sketch, and `?cloud-reference`, read by a development build's
// engine, draws the reference march. `?width=` and `?height=` set the canvas's size in pixels.
// `?turn=` sweeps the settled camera for that many frames and holds it where the sweep stops: the
// page then captures the frame just after the turn, and the settled frame at the same view after
// it. `?drift=` then drifts the settled clouds forward and back for that many frames, at the rate
// that `?drift-rate=` passes to the sketch, and stops them where they started: the page captures
// the frame just after the drift, and the settled frame after it. `?behind=` draws the sketch of a
// light behind a cloud (sketches/behind-cloud-sketch.ts) in the scene's place, with the switches that
// the value holds as a query.
import { createEngine } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots, watchEngine } from './lib/engine-watch';
import { progress, run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
/**
 * The frames that the page lets the engine draw before it captures: past the frames that the
 * history averages, the reference's many more, with a margin for the frames that build pipelines.
 */
const FRAMES = params.has('cloud-reference') ? 320 : 100;
/**
 * The longest wait for those frames, for a software GPU that draws a few frames in a second on a
 * busy CI machine.
 */
const LIMIT_MS = 150_000;

/** Waits until the engine has presented `frames` frames after the current one; false after the limit. */
function presented(slots: Int32Array, frames: number): Promise<boolean> {
	const start = performance.now();
	const first = Atomics.load(slots, Slot.FramePresented);
	return new Promise((resolve) => {
		const check = () => {
			if (Atomics.load(slots, Slot.FramePresented) - first >= frames) resolve(true);
			else if (performance.now() - start > LIMIT_MS) resolve(false);
			else requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
	});
}

run('cloud-grain', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const width = Number(params.get('width') ?? 320);
	const height = Number(params.get('height') ?? 180);
	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	const stopWatch = watchEngine();
	const behind = params.get('behind');
	const sketch = new URL(
		behind === null
			? './sketches/cloud-grain-sketch.ts'
			: `./sketches/behind-cloud-sketch.ts?${behind}&lang.ts`,
		import.meta.url,
	);
	if (params.get('clouds') === 'off') sketch.searchParams.set('clouds', 'off');
	for (const kind of ['layered', 'sea']) if (params.has(kind)) sketch.searchParams.set(kind, '');
	const scale = params.get('scale');
	if (scale) sketch.searchParams.set('scale', scale);
	const rate = params.get('drift-rate');
	if (rate) sketch.searchParams.set('drift-rate', rate);
	// FXAA would smooth some of the grain that the checks measure.
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, antialias: 'msaa' });
	await engine.firstFrame;
	await engine.presetChecked;
	const slots = engineSlots();
	if (!slots) throw new Error('the engine handed no control block to a worker');
	let settled = await presented(slots, FRAMES);
	const turn = Number(params.get('turn') ?? 0);
	let turned: string | undefined;
	if (turn > 0) {
		engine.postToSketch('turn', turn);
		settled &&= await presented(slots, turn + 2);
		turned = toBase64((await engine.captureFrame()).pixels);
		settled &&= await presented(slots, FRAMES);
	}
	const drift = Number(params.get('drift') ?? 0);
	let drifted: string | undefined;
	if (drift > 0) {
		engine.postToSketch('drift', drift);
		settled &&= await presented(slots, drift + 2);
		drifted = toBase64((await engine.captureFrame()).pixels);
		settled &&= await presented(slots, FRAMES);
	}
	progress(settled ? `drew ${FRAMES} frames` : 'did not draw its frames in time');
	const frame = await engine.captureFrame();
	const reported = {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		settled,
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
		turned,
		drifted,
	};
	await engine.destroy();
	stopWatch();
	return reported;
});
