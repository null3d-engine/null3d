// Cancels two starts of the engine, one before the GPU probe finishes and one once the core is
// ready, and reports how each rejected. Then starts an engine on a fresh canvas, which must run, and
// takes the canvases off the page, so no worker keeps one. With ?start=held it cancels one start a
// moment after the core is ready, for a test that keeps a worker's script from loading, and reports
// how long the cancel took.
import { createEngine } from '@null3d/engine';
import { framesDrawn } from './lib/measure';
import { run } from './lib/result';

const sketch = new URL('./sketches/empty-sketch.ts', import.meta.url);

/** How many measurements may pass before a running engine shows the frames that its start drew. */
const MEASUREMENTS = 8;

function freshCanvas(): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	document.body.append(canvas);
	return canvas;
}

async function cancelled(
	start: (controller: AbortController) => Promise<unknown>,
): Promise<string> {
	const controller = new AbortController();
	try {
		await start(controller);
		return 'started';
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/** How long after the core is ready the page cancels a start whose worker is held, in ms. */
const HELD_MS = 1000;

run('abort', async () => {
	if (new URLSearchParams(location.search).get('start') === 'held') {
		let at = 0;
		const held = await cancelled((controller) =>
			createEngine({
				canvas: freshCanvas(),
				sketch,
				signal: controller.signal,
				onProgress: (stage) => {
					if (stage !== 'core') return;
					setTimeout(() => {
						at = performance.now();
						controller.abort(new Error('cancelled while held'));
					}, HELD_MS);
				},
			}),
		);
		return { held, cancelMs: performance.now() - at };
	}
	const early = await cancelled((controller) => {
		const starting = createEngine({ canvas: freshCanvas(), sketch, signal: controller.signal });
		controller.abort(new Error('cancelled early'));
		return starting;
	});
	const late = await cancelled((controller) =>
		createEngine({
			canvas: freshCanvas(),
			sketch,
			signal: controller.signal,
			onProgress: (stage) => {
				if (stage === 'core') controller.abort(new Error('cancelled after the core'));
			},
		}),
	);
	const engine = await createEngine({ canvas: freshCanvas(), sketch });
	await engine.firstFrame;
	// The check reads the start and not the pace: the frames that followed it, in windows that
	// repeat while the engine draws none.
	const framesAfter = await framesDrawn(engine, 0.5, MEASUREMENTS);
	await engine.destroy();
	// A worker that drew keeps its canvas for the next engine while the canvas is on the page.
	for (const canvas of document.querySelectorAll('canvas')) canvas.remove();
	return { early, late, framesAfter };
});
