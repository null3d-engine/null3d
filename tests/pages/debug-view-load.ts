// Keeps a live engine on the page for the test of a debug view's load. The page marks its body once
// the sketch has drawn, `showView` asks the sketch for a view, and `lastFrame` is the number of the
// sketch's last frame. `warm` turns true once the scene's warm-up after the view's call ended. The sketch reads the page's switches too.
import { createEngine } from '@null3d/engine';

declare global {
	interface Window {
		/** Asks the sketch for the debug view `view`. */
		showView: (view: string) => void;
		/** The number of the sketch's last frame. */
		lastFrame: number;
		/** True once the warm-up that followed the last call for a view has ended. */
		warm: boolean;
		/** Ends the engine. */
		endEngine: () => Promise<void>;
	}
}

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const sketch = new URL('./sketches/debug-view-load-sketch.ts', import.meta.url);
sketch.search = location.search;
window.lastFrame = 0;
window.warm = false;
const engine = await createEngine({
	canvas,
	sketch,
	maxPixelRatio: 1,
	preset: 'low',
	onSketchMessage(name, frame) {
		if (name === 'warm') window.warm = true;
		else window.lastFrame = frame as number;
	},
});
window.endEngine = async () => {
	await engine.destroy();
};
window.showView = (view) => {
	window.warm = false;
	engine.postToSketch('view', view);
};
// A rejection that reaches the page is an error of the test, as a console error would be.
window.addEventListener('unhandledrejection', (event) => {
	console.error(event.reason);
});
document.body.dataset.drawn = engine.mode.latency;
