// The water state grid's cost, for the effect cost page: a lake whose surface reads the preset's
// grid (64 texels at Low up to 256 at Ultra on WebGPU, 192 on WebGL2) that a steady push feeds,
// with the reflection at the longest cadence so its cost does not hide the grid's. The page's 'water-state' message turns the solver pass on, 'water-state-off'
// turns it off while the surface keeps reading the last state, and 'settled' follows.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

const SIDES = 64;
const LAKE = 40;
const shore: [number, number][] = Array.from({ length: SIDES }, (_, k) => {
	const angle = (k / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * LAKE, Math.sin(angle) * LAKE];
});

export default defineSketch((ctx) => {
	const { scene, page, time } = ctx;
	scene.setBackground('#87a6c4');
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.5 });
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 2.5 });
	const camera = scene.createPerspectiveCamera({
		fov: 55,
		near: 0.05,
		far: 200,
		position: [0, 8, 22],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore, depth: 4, shoreWidth: 4 },
		camera,
		reflectionEvery: { low: 16, medium: 16, high: 16, ultra: 16 },
		state: { origin: [-32, -32], size: [64, 64] },
	});
	const push = { x: 0, z: 0, radius: 4, strength: 2, foam: 0.5 };
	let settle: (() => void) | undefined;
	let on = true;
	page.onMessage((type) => {
		if (type === 'water-state') {
			on = true;
			water.state?.setEnabled(true);
			settle = () => page.post('settled');
		} else if (type === 'water-state-off') {
			on = false;
			water.state?.setEnabled(false);
			settle = () => page.post('settled');
		}
	});
	return {
		onUpdate() {
			// The push follows a slow circle, so the solver works the same on both sides.
			const angle = time.now * 0.6;
			push.x = Math.cos(angle) * 10;
			push.z = Math.sin(angle) * 10;
			water.state?.push(push);
			water.update();
			if (settle) {
				const report = settle;
				settle = undefined;
				report();
			}
			void on;
		},
	};
});
