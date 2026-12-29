// One piece from each maker of @null3d/cloth, for the test that checks the add-on's frame path
// allocates nothing. The engine runs this sketch on the page's own thread, so the loop is a function
// on the page's global object that the test calls. Each iteration calls the update of one frame.
import { createCloth } from '@null3d/cloth';
import { defineSketch } from '@null3d/engine';

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as { __null3dClothFrameLoop?: (iterations: number) => void };

export default defineSketch((ctx) => {
	const { scene, time } = ctx;
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3] });
	const camera = scene.createPerspectiveCamera({ position: [0, 2, 8], target: [0, 2, 0] });
	scene.setActiveCamera(camera);
	const cloth = createCloth(ctx, { camera });
	cloth.flag({ at: [-3, 4, 0] });
	cloth.awning({ at: [2, 3, 0], width: 2, depth: 1 });
	cloth.bunting({ from: [-3, 3, 0], to: [3, 3, 0] });
	cloth.rope({ from: [-3, 1, 0], to: [3, 1, 0] });
	cloth.sheet({
		corners: [
			[-1, 2, 1],
			[1, 2, 1],
			[1, 1, 1],
			[-1, 1, 1],
		],
	});
	// A time between two of the solver's steps, as a running view's clock has. The solver's steps for
	// it are asked for once, so the loop runs the part that every frame runs. A request for new steps
	// is a message to a worker, which makes objects of its own.
	scope.__null3dClothFrameLoop = (iterations) => {
		(time as { now: number }).now = 2.3751;
		for (let i = 0; i < iterations; i++) cloth.update();
	};
	return {
		onUpdate() {
			cloth.update();
		},
	};
});
