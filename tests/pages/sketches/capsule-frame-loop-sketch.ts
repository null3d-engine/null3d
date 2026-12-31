// Capsule shadows in a still scene, for the test that checks the per-frame update allocates
// nothing. The engine runs this sketch on the page's own thread, so the loop is a function on the
// page's global object that the test calls. Each iteration gives the scene its capsules again, as
// a sketch that moves its people does.
import { defineSketch } from '@null3d/engine';
import { CAPSULE_FLOATS } from '../../../packages/engine/src/generated/core';

/** The capsules the scene gives, and the numbers of each. */
const COUNT = 12;

/** The page's global object, which holds the loop that the test runs. */
const scope = globalThis as {
	__null3dCapsuleFrameLoop?: (iterations: number) => void;
};

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ position: [0, 2.6, 4.2], target: [0, 0.4, 0.4] }),
	);
	scene.createAmbientLight({ intensity: 1 });
	scene.createMesh({
		mesh: geometry.box({ width: 30, height: 0.2, depth: 30 }),
		material: materials.standard({ color: '#c0c0c0', roughness: 1 }),
		position: [0, -0.1, 0],
	});
	const capsules = new Float64Array(COUNT * CAPSULE_FLOATS);
	for (let k = 0; k < COUNT; k++) {
		const at = k * CAPSULE_FLOATS;
		const x = (k - (COUNT - 1) / 2) * 0.8;
		capsules[at] = x;
		capsules[at + 1] = 0.3;
		capsules[at + 3] = x;
		capsules[at + 4] = 1.35;
		capsules[at + 6] = 0.25;
	}
	scene.setCapsuleShadows(capsules, COUNT);
	scope.__null3dCapsuleFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) scene.setCapsuleShadows(capsules, COUNT);
	};
});
