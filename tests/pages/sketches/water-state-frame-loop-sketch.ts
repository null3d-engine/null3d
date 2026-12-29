// A lake with a water state grid, for the test that checks the add-on's frame path allocates
// nothing. The engine runs this sketch on the page's own thread, so the loop is a function on the
// page's global object that the test calls. Each iteration gives the grid the same push and updates
// the water, which packs the push, sends it to the pass and updates the surface's settings.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as { __null3dWaterStateFrameLoop?: (iterations: number) => void };

const SIDES = 32;
const shore: [number, number][] = Array.from({ length: SIDES }, (_, k) => {
	const angle = (k / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * 8, Math.sin(angle) * 8];
});

export default defineSketch((ctx) => {
	const { scene } = ctx;
	const camera = scene.createPerspectiveCamera({ position: [0, 4, 10], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore, depth: 2, shoreWidth: 1 },
		state: { origin: [-8, -8], size: [16, 16], width: 32, height: 32 },
	});
	const grid = water.state;
	const push = { x: 0, z: 0, radius: 2, strength: 1, foam: 0.4 } as const;
	scope.__null3dWaterStateFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			grid?.push(push);
			water.update();
		}
	};
	return {
		onUpdate() {
			water.update();
		},
	};
});
