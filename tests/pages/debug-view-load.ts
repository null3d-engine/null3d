// Keeps a live engine on the page for the test of a debug view's load. The page marks its body once
// the sketch has drawn, `showView` asks the sketch for a view, and `lastFrame` is the number of the
// sketch's last frame. The sketch reads the page's switches too.
import { createEngine } from '@null3d/engine';

declare global {
	interface Window {
		/** Asks the sketch for the debug view `view`. */
		showView: (view: string) => void;
		/** The number of the sketch's last frame. */
		lastFrame: number;
		/** Ends the engine. */
		endEngine: () => Promise<void>;
	}
}

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const sketch = new URL('./sketches/debug-view-load-sketch.ts', import.meta.url);
sketch.search = location.search;
window.lastFrame = 0;
const engine = await createEngine({
	canvas,
	sketch,
	maxPixelRatio: 1,
	preset: 'low',
	onSketchMessage(_name, frame) {
		window.lastFrame = frame as number;
	},
});
window.endEngine = () => engine.destroy();
window.showView = (view) => engine.postToSketch('view', view);
document.body.dataset.drawn = engine.mode.latency;
