// A start that goes on with WebGL2 when the GPU refuses a shader of the engine on WebGPU. The canvas of
// the failed start can never draw with WebGL2, so the second start needs a new one, and only the page
// may replace its canvas.

import type { EngineError } from '../errors/engine-error';
import type { Engine } from './engine';
import { refusedInPage } from './path-store';

/**
 * Starts an engine, and starts it once more on a new canvas when the GPU refused a shader of the
 * engine on the WebGPU path that the engine chose (E1309). The second start draws with WebGL2, so the
 * player sees the scene in place of a black canvas. The new canvas is a copy of the first as it was
 * before the start, with its id, classes and attributes, and takes its place in the page. Listeners
 * that the page added to the first canvas do not move, so add them in `start`.
 *
 * `start` gets the canvas, calls `createEngine` with it, and gives back the engine. It may run twice,
 * and the sketch's setup with it, so it must not repeat what may happen only once, such as a message to
 * a server. The engine of the failed start is destroyed before the second.
 *
 * Resolves with the engine once its first frame has drawn. Any other failure, and one of the second
 * start, rejects, and its engine is destroyed too.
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
	try {
		return await draw(canvas);
	} catch (error) {
		if ((error as EngineError | undefined)?.code !== 'E1309' || !refusedInPage()) throw error;
	}
	canvas.replaceWith(fresh);
	return draw(fresh);
}
