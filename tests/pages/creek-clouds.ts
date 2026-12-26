// Starts Creek live (tests/pages/creek-clouds.html) and captures its sea of cloud once the scene has
// settled. The page's switches reach the sketch: `still-route` and `view=` hold the camera,
// `cloud-clock=` holds the clouds and the sky at one time, `cloud-reference` marches the reference, and
// `without=clouds` leaves the cloud out. `?width=` and `?height=` set the canvas's size in pixels.
// `?wait=` lets that many frames pass before the capture, and `?frames=` averages that many frames
// in a row, which the reference needs. `?again=` captures one more frame that many frames later,
// so a test can tell the pixels that move on their own. The page returns the average as 32-bit
// floats in levels of 255, and the later frame as 8-bit levels.
import { createEngine } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots, watchEngine } from './lib/engine-watch';
import { progress, run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
/** The longest wait for the frames that the page asks for. */
const LIMIT_MS = 300_000;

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

run('creek-clouds', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const width = Number(params.get('width') ?? 640);
	const height = Number(params.get('height') ?? 360);
	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	const stopWatch = watchEngine();
	const sketch = new URL('../../examples/showcase/creek/sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({ canvas, sketch, stats: false, maxPixelRatio: 1 });
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.settled;
	progress('the scene settled');
	const slots = engineSlots();
	if (!slots) throw new Error('the engine handed no control block to a worker');
	let drawn = await presented(slots, Number(params.get('wait') ?? 30));
	const frames = Math.max(1, Number(params.get('frames') ?? 1));
	const sum = new Float32Array(width * height * 4);
	let size = [0, 0];
	for (let k = 0; k < frames; k++) {
		const frame = await engine.captureFrame();
		size = [frame.width, frame.height];
		for (let i = 0; i < sum.length; i++) sum[i] = (sum[i] ?? 0) + (frame.pixels[i] ?? 0);
	}
	for (let i = 0; i < sum.length; i++) sum[i] = (sum[i] ?? 0) / frames;
	progress(`averaged ${frames} frames`);
	const later = Number(params.get('again') ?? 0);
	let again: string | undefined;
	if (later > 0) {
		drawn &&= await presented(slots, later);
		again = toBase64((await engine.captureFrame()).pixels);
	}
	const reported = {
		tier: engine.capabilities.tier,
		drawn,
		width: size[0],
		height: size[1],
		pixels: toBase64(new Uint8Array(sum.buffer)),
		again,
	};
	await engine.destroy();
	stopWatch();
	return reported;
});
