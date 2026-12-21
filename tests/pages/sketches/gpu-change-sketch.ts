// A sketch with no scene that tells the page each change of the GPU that it hears, with the updates
// it had run by then. Its first handler throws, which must not keep the engine or the second handler
// from going on. It keeps the whole canvas, so dynamic resolution never changes its frames. Only the
// lowest quality level after a GPU loss goes below that, so each change comes with the render scale.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ engine, page, quality }) => {
	quality.set({ minRenderScale: 1 });
	let updates = 0;
	engine.onGpuChange((state) => {
		throw new Error(`the sketch's first handler threw at ${state}`);
	});
	engine.onGpuChange((state) => page.post('gpu', { state, updates, scale: quality.renderScale }));
	return {
		onUpdate() {
			updates++;
		},
	};
});
