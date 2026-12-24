// Settling leaves of @null3d/particles, for the test that checks their frame path allocates nothing.
// The engine runs this sketch on the page's own thread, so the loop is a function on the page's
// global object that the test calls. Each iteration calls the update of one frame, and moves the
// time on, so that leaves fall, float, come to rest and set off within the loop.
import { defineSketch } from '@null3d/engine';
import { createLeaves } from '@null3d/particles';

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as { __null3dLeavesFrameLoop?: (iterations: number) => void };

export default defineSketch(async (ctx) => {
	const { scene, time } = ctx;
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3] });
	const camera = scene.createPerspectiveCamera({ position: [0, 3, 8], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const leaves = await createLeaves(ctx, {
		from: [{ at: [0, 3, 0], radius: 3 }],
		ground: { size: 16, height: (x, z) => 0.1 * Math.sin(x) * Math.cos(z) },
		water: {
			level: 0,
			ripple: 0.5,
			waveAmplitude: 0.2,
			bodies: [
				{
					contains: (_x, z) => z > 1,
					currentAt(_x, _z, out) {
						out[0] = 0.4;
						out[1] = 0;
					},
				},
			],
		},
		// Air that lifts the leaves again and again.
		wind: {
			air: {
				base: [3, 0, 0.5, 3],
				gust: [2, 14, 2, 6],
				swirl: [2, 0.08, 1.2],
				sent: [0, 0, 0, 0],
				surge: [4, 13, 4.5, 1.2],
			},
		},
		count: 400,
		moving: 128,
		rate: 20,
	});
	// A typed array holds the time, because a number that a closure keeps takes memory at each change.
	const now = Float64Array.of(1);
	scope.__null3dLeavesFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			now[0] = (now[0] as number) + 1 / 60;
			(time as { now: number }).now = now[0];
			leaves.update();
		}
	};
	return {
		onUpdate() {
			leaves.update();
		},
	};
});
