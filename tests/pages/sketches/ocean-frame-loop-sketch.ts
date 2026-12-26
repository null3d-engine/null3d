// A sea that a boat reads, for the test that checks the ocean's frame path allocates nothing. The
// engine runs this sketch on the page's own thread, so the loop is a function on the page's global
// object that the test calls. Each iteration moves the time on, updates the sea and reads its height.
// The time moves as far as makes the sea transform one band in every iteration, so an object that a
// transform makes counts as one in each frame. The bands are flat: a read
// does the same work, and gives a whole number. A fraction that a call returns is an object of the
// caller's own until the browser has built both as one piece.
import { defineSketch } from '@null3d/engine';
import { createOcean, OCEAN_BANDS } from '@null3d/water';

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as { __null3dOceanFrameLoop?: (iterations: number) => void };

export default defineSketch((ctx) => {
	const { scene, time } = ctx;
	const camera = scene.createPerspectiveCamera({ position: [0, 6, 18], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const ocean = createOcean(ctx, {
		camera,
		bands: OCEAN_BANDS.map((band) => ({ ...band, height: 0 })),
	});
	// A list holds the time, because a number that a closure keeps takes memory at each change.
	const now = Float64Array.of(1);
	const height = new Float64Array(1);
	scope.__null3dOceanFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			now[0] = (now[0] as number) + 1 / 15;
			(time as { now: number }).now = now[0];
			ocean.update();
			height[0] = ocean.heightAt(1.37, -20.3);
		}
	};
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
