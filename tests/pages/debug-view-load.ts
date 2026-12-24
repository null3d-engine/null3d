// Keeps a live engine on the page for the test of a debug view's load. The page marks its body once
// the sketch has drawn, and `showView` asks the sketch for a view.
import { createEngine } from '@null3d/engine';

declare global {
	interface Window {
		/** Asks the sketch for the debug view `view`. */
		showView: (view: string) => void;
	}
}

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const engine = await createEngine({
	canvas,
	sketch: new URL('./sketches/debug-view-load-sketch.ts', import.meta.url),
	maxPixelRatio: 1,
	preset: 'low',
});
window.showView = (view) => engine.postToSketch('view', view);
document.body.dataset.drawn = engine.mode.latency;
