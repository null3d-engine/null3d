// The page module, on the main thread: it owns the DOM and starts the engine.
import { createEngine, startWithFallback } from '@null3d/engine';
import { showFailure } from './failure';

const canvas = document.querySelector('canvas');
if (!canvas) throw new Error('The page has no canvas element.');

try {
	// Runs a second time, with a new canvas and WebGL2, on a device that refuses the WebGPU shaders.
	await startWithFallback(canvas, (canvas) =>
		createEngine({ canvas, sketch: new URL('./sketch.ts', import.meta.url) }),
	);
} catch (error) {
	showFailure();
	throw error;
}
