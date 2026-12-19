// The fresh project's sketch: a lit box on a floor beside a torus knot from the geometry package,
// whose arrays pass through the impostors package's merge, seen through orbit controls from the
// controls package, and through an effect of the project's own shader file. It poses the scene from
// the sketch time alone, so a hold at one time draws the same frame on every run.
import { createOrbitControls } from '@null3d/controls';
import { defineSketch } from '@null3d/engine';
import { torusKnot } from '@null3d/geometry';
import { mergeFarGeometry } from '@null3d/impostors';
import warmth from './warmth.wgsl';

/** How fast the box turns, in radians per second. */
const TURN_SPEED = 0.8;

export default defineSketch((ctx) => {
	const { scene, geometry, materials, post, time } = ctx;
	scene.setBackground('#101418');
	const camera = scene.createPerspectiveCamera({ fov: 60, position: [0, 2.5, 5] });
	scene.setActiveCamera(camera);
	const controls = createOrbitControls(ctx, camera, { target: [0, 0.5, 0] });
	scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.4 });
	post.addEffect({ wgsl: warmth, uniforms: { warmth: 0.1 } });

	const box = geometry.box();
	const cube = scene.createMesh({
		mesh: box,
		material: materials.standard({ color: '#e8554e' }),
		position: [0, 0.5, 0],
		dynamic: true,
	});
	scene.createMesh({
		mesh: geometry.fromArrays(
			mergeFarGeometry([{ arrays: torusKnot({ radius: 0.4, tube: 0.12 }) }]),
		),
		material: materials.standard({ color: '#4a8cff', roughness: 0.4 }),
		position: [1.6, 0.6, 0],
	});
	scene.createMesh({
		mesh: box,
		material: materials.unlit({ color: '#2d3a4a' }),
		position: [0, -0.1, 0],
		scale: [6, 0.2, 6],
	});

	return {
		onUpdate(dt) {
			controls.update(dt);
			const angle = time.now * TURN_SPEED;
			cube.setRotation(0, Math.sin(angle / 2), 0, Math.cos(angle / 2));
		},
	};
});
