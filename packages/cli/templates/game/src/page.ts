// The page module, on the main thread: it owns the DOM, starts the engine and shows the score.
import { createEngine, startWithFallback } from '@null3d/engine';
import { showFailure } from './failure';

const canvas = document.querySelector('canvas');
const score = document.querySelector('#score');
if (!canvas || !score) throw new Error('The page needs its canvas and its score element.');

try {
	// Runs a second time, with a new canvas and WebGL2, on a device that refuses the WebGPU shaders.
	await startWithFallback(canvas, async (canvas) => {
		const engine = await createEngine({
			canvas,
			sketch: new URL('./sketch.ts', import.meta.url),
		});

		// The sketch posts the score each time a gem is taken.
		engine.onSketchMessage((name, data) => {
			if (name === 'score') score.textContent = `Gems: ${String(data)}`;
		});
		return engine;
	});
} catch (error) {
	showFailure();
	score.remove();
	throw error;
}
