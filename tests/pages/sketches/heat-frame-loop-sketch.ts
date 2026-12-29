// The heat shimmer of @null3d/particles, for the test that checks its frame path allocates nothing.
// The engine runs this sketch on the page's own thread, so the loop is a function on the page's
// global object that the test calls. Each iteration calls the update of one frame. The strength
// changes each time, as it does under a sun that sets, and the camera sits at a fractional place.
import { defineSketch } from '@null3d/engine';
import { createHeatShimmer } from '@null3d/particles';

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as { __null3dHeatFrameLoop?: (iterations: number) => void };

export default defineSketch((ctx) => {
	const { scene } = ctx;
	const camera = scene.createPerspectiveCamera({
		position: [0.37, 3.21, 8.43],
		target: [0.12, 0.5, 0],
	});
	camera.setLensShift(0.13, 0.07);
	scene.setActiveCamera(camera);
	const shimmer = createHeatShimmer(ctx, camera, {
		air: [
			{ position: [0.5, 0, -40.5], size: [60, 3.5, 40] },
			{ position: [8.25, 4.5, -30], size: [6, 2, 6], strength: 0.7 },
			{ position: [-9, 0.25, -20], size: [1, 2, 1], strength: 1.6 },
		],
	});
	// The strengths are objects of the list, because of its text, so that the loop itself makes none.
	const strengths: unknown[] = ['', 0.91, 0.73, 0.52, 0.37];
	scope.__null3dHeatFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) shimmer.update(strengths[1 + (i & 3)] as number);
	};
	return {
		onUpdate() {
			shimmer.update(0.5);
		},
	};
});
