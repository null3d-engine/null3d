// Runs the sketch whose squares move while full memory stops the frames. It asks for a capture while
// the memory is full, and notes the answer and how long it took. Then it lets the sketch free the
// memory, and gives the mean brightness of each quarter of the picture. ?gpu=, ?move=, ?stop= and
// ?taa choose the run. ?threads=off runs the sketch on the page's thread, and ?pause pauses the
// engine for a moment while the memory is full.
import { createEngine, EngineError } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The engine's lowest memory maximum, in MiB, which the sketch fills quickly. */
const MEMORY_MIB = 256;
/** How long the engine stays paused. */
const PAUSE_MS = 300;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

run('memory-stopped', async () => {
	const canvas = document.querySelector('canvas') as HTMLCanvasElement;
	const heard: string[] = [];
	const waits = {
		full: Promise.withResolvers<void>(),
		done: Promise.withResolvers<void>(),
	};
	const sketch = new URL('/tests/pages/sketches/memory-stopped-sketch.ts', location.origin);
	for (const name of ['move', 'stop', 'taa']) {
		const value = params.get(name);
		if (value !== null) sketch.searchParams.set(name, value);
	}
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		gpu: params.get('gpu') === 'webgl2' ? 'webgl2' : 'auto',
		sketchThread: params.get('threads') === 'off' ? 'main' : 'worker',
		memory: { maximumMiB: MEMORY_MIB },
		onSketchError: (error) => heard.push(error.message),
		onSketchMessage: (name) => waits[name as keyof typeof waits]?.resolve(),
	});
	const failed = new Promise<never>((_, reject) => {
		engine.onFailure(reject);
	});
	try {
		await Promise.race([waits.full.promise, failed]);
		if (params.has('pause')) {
			engine.setPaused(true);
			await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
			engine.setPaused(false);
		}
		const from = performance.now();
		const failure = await engine.captureFrame().then(
			() => 'captured',
			(error: unknown) => error,
		);
		const whileFull = messageOf(failure);
		const { code, docs } = failure instanceof EngineError ? failure : {};
		const answerMs = performance.now() - from;
		engine.postToSketch('free');
		await Promise.race([waits.done.promise, failed]);
		const { width, height, pixels } = await engine.captureFrame();
		const sums = [0, 0, 0, 0];
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const quarter = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
				sums[quarter] = (sums[quarter] as number) + (pixels[(y * width + x) * 4] as number);
			}
		const [topLeft, topRight, bottomLeft, bottomRight] = sums.map(
			(sum) => sum / ((width * height) / 4),
		);
		return {
			heard,
			whileFull,
			code,
			docs,
			answerMs,
			tier: engine.capabilities.tier,
			quarters: { topLeft, topRight, bottomLeft, bottomRight },
		};
	} finally {
		await engine.destroy();
	}
});
