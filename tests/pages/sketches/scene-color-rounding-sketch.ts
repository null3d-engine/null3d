// A quad that fills the view with a linear color that ramps from one value to another across the
// screen. A device that writes the packed small float scene color truncates or rounds each write to
// the format's steps, which band a smooth ramp; the scene shaders dither each write, so the ramp's
// mean follows the values and its bands break up. tests/image/scene-color-rounding.spec.ts reads the
// frame's columns against the values that the ramp holds.
import { defineSketch } from '@null3d/engine';

/** The ramp's linear color at the quad's left and right edges, which reach past the view. */
const LEFT = 0.9;
const RIGHT = 1.0;
/** The quad's half width in the world: wider than the view at a 4:3 canvas. */
const HALF_WIDTH = 1.4;

export default defineSketch(({ scene, materials, geometry, post }) => {
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: 2,
			near: 0.1,
			far: 10,
			position: [0, 0, 5],
			target: [0, 0, 0],
		}),
	);
	const x = HALF_WIDTH;
	const positions = new Float32Array([-x, -1, 0, x, -1, 0, -x, 1, 0, x, 1, 0]);
	const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
	const colors = new Float32Array([
		LEFT,
		LEFT,
		LEFT,
		RIGHT,
		RIGHT,
		RIGHT,
		LEFT,
		LEFT,
		LEFT,
		RIGHT,
		RIGHT,
		RIGHT,
	]);
	const indices = new Uint16Array([0, 1, 3, 0, 3, 2]);
	scene.createMesh({
		mesh: geometry.fromArrays({ positions, normals, colors, indices }),
		material: materials.unlit({ color: '#ffffff', vertexColors: true }),
	});
	return {};
});
