// Draws one batch of more matrices than one round of texture writes holds, and moves every row of it
// in every frame. The rows that one round has room for cover the left half of the picture, and the
// rest cover the right half in another color, so a lost row leaves a hole that names its part. The
// page captures the scene at rest, during the moves, with the last rows moved away, and at rest again,
// and measures the frames of the moves. ?batch= names a static or a dynamic batch.
import { createEngine } from '@null3d/engine';
import { progress, run, toBase64 } from './lib/result';

/** The seconds of the measured moves, and the captures that follow during them. */
const SECONDS = 4;
const DURING = 6;

run('large-matrices', async () => {
	const params = new URLSearchParams(location.search);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/large-matrices-sketch.ts', import.meta.url);
	sketch.searchParams.set('batch', params.get('batch') ?? 'static');
	const started = performance.now();
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, preset: 'low' });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const ask = async (state: string) => {
		const answer = new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((name, data) => {
				if (name !== 'state' || data !== state) return;
				off();
				resolve();
			});
		});
		engine.postToSketch('state', state);
		await answer;
		progress(`state ${state}`);
	};
	await engine.firstFrame;
	const firstFrameMs = performance.now() - started;
	const pictures: Record<string, string> = {};
	const shares: Record<string, { left: number; right: number }> = {};
	/** Captures the frame, and counts the pixels of each half that the background shows through. */
	const capture = async (name: string) => {
		const { width, height, pixels } = await engine.captureFrame();
		const open = { left: 0, right: 0 };
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const at = (y * width + x) * 4;
				const [r = 0, g = 0, b = 0] = pixels.subarray(at, at + 3);
				if (r + g + b < 160) open[x < width / 2 ? 'left' : 'right']++;
			}
		const half = (width * height) / 2;
		shares[name] = { left: open.left / half, right: open.right / half };
		const picture = toBase64(pixels);
		pictures[name] = picture;
		return { picture, width, height };
	};
	await ask('rest');
	const still = await capture('still');
	await ask('move');
	const moving = await engine.measure(SECONDS);
	let odd = 0;
	for (let k = 0; k < DURING; k++) {
		const { picture } = await capture('moving');
		if (picture !== still.picture) odd++;
	}
	await ask('away');
	await capture('away');
	await ask('rest');
	const after = await capture('after');
	const { mode, capabilities } = engine;
	await engine.destroy();
	return {
		tier: capabilities.tier,
		latency: mode.latency,
		size: [still.width, still.height],
		firstFrameMs,
		moving: {
			frames: moving.frames,
			intervalMs: moving.intervalMs,
			cpuMs: moving.cpuMs,
			uploadBytes: moving.uploadBytes,
			drawingMs: moving.threads['render-worker']?.busyMs,
		},
		shares,
		during: DURING,
		odd,
		same: after.picture === still.picture,
		pictures,
		failures,
	};
});
