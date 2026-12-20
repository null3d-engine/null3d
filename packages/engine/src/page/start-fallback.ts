// A start that goes on with WebGL2 when the GPU refuses a shader of the engine on WebGPU. The canvas of
// the failed start can never draw with WebGL2, so the second start needs a new one, and only the page
// may replace its canvas.

import { type EngineError, errorFixesReady } from '../errors/engine-error';
import type { Engine } from './engine';
import { refusedInPage } from './path-store';

/**
 * Starts an engine, and starts it once more on a new canvas when the GPU refused a shader of the
 * engine on the WebGPU path that the engine chose (E1309). The second start draws with WebGL2, so the
 * player sees the scene in place of a black canvas. The new canvas is a copy of the first as it was
 * before the start, with its id, classes and attributes, and takes its place in the page. It has none
 * of the listeners that the page added to the first canvas. So add them in `start`, to the canvas that
 * it gets, and keep no other reference to the first canvas.
 *
 * `start` gets the canvas, calls `createEngine` with it, and gives back the engine. It may run twice,
 * and the sketch's setup with it, so it must not repeat what may happen only once, such as a message to
 * a server. The engine of the failed start is destroyed before the second. Show an error text only after
 * this function rejects: one that `start` shows stays over the scene of the second start.
 *
 * Resolves with the engine once its first frame has drawn. Any other failure rejects, and its engine
 * is destroyed too. The error of a second start that fails names the first failure as well.
 *
 * @example
 * ```ts
 * const engine = await startWithFallback(canvas, (canvas) =>
 *   createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) }),
 * );
 * ```
 *
 * @category api/engine
 */
export async function startWithFallback(
	canvas: HTMLCanvasElement,
	start: (canvas: HTMLCanvasElement) => Promise<Engine>,
): Promise<Engine> {
	const fresh = canvas.cloneNode() as HTMLCanvasElement;
	const draw = async (on: HTMLCanvasElement) => {
		const engine = await start(on);
		try {
			await engine.firstFrame;
		} catch (error) {
			await engine.destroy();
			throw error;
		}
		return engine;
	};
	let first: EngineError;
	try {
		return await draw(canvas);
	} catch (error) {
		first = error as EngineError;
		if (first?.code !== 'E1309' || !refusedInPage()) throw error;
	}
	canvas.replaceWith(fresh);
	try {
		return await draw(fresh);
	} catch (error) {
		// An error that still waits for its fix takes it only while its message is as it was made.
		await errorFixesReady();
		if (error instanceof Error)
			error.message += `\n\nThis was the second start. The first, on WebGPU, failed too: ${first.message}`;
		throw error;
	}
}
