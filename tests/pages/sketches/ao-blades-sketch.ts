// Thin upright blades on flat, open ground, all in the ground's own color and all lit by ambient
// light alone from straight above. Most blades are narrower than a pixel, so ambient occlusion's
// steps, which run at half the render size, see each as a texel or two that no texel beside it
// continues. Nothing in the scene hides the sky, so the picture must stay even. The color is
// dark under a strong light, so almost no light bounces between the blades. ?ao turns the occlusion
// on. ?tall makes a thick field of long blades, which the occlusion must still darken.
// ?zoom looks through a long lens with a short reach of the occlusion, so few texels lie near a blade.
// The blades draw no levels of detail, which would leave most of them out.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const TALL = params.has('tall');
const ZOOM = params.has('zoom');

/** The blades of one pad, the pad's half width, and each blade's half width and height, in meters. */
const BLADES = ZOOM ? 400 : 100;
const PAD = 0.47;
const HALF_WIDTH = TALL ? 0.006 : 0.0015;
const HEIGHT = TALL ? 0.35 : 0.05;
/** The pads along each side of the field, and the distance from one to the next, in meters. */
const SIDE = 60;
const STEP = 0.6;

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	quality.set({ governor: false, aoScale: 0.5 });
	post.set({
		ao: params.has('ao') ? { radius: ZOOM ? 0.25 : 0.7 } : false,
		bloom: false,
		vignette: false,
	});
	scene.setBackground('#8090a0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: ZOOM ? 25 : 60,
			near: 0.3,
			far: 500,
			position: [0, 1.7, 0],
			target: [0, 0.4, 8],
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 30 });
	const matte = (color: [number, number, number]) =>
		materials.standard({ color, roughness: 1, metalness: 0 });
	const ground = matte([0.02, 0.02, 0.02]);
	const floor = scene.createMesh({
		mesh: geometry.plane({ width: 80, height: 80 }),
		material: ground,
	});
	floor.setRotation(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
	const positions = new Float32Array(BLADES * 9);
	const normals = new Float32Array(BLADES * 9);
	const indices = new Uint16Array(BLADES * 6);
	for (let k = 0; k < BLADES; k++) {
		const out = PAD * Math.sqrt((k + 0.5) / BLADES);
		const [x, z] = [Math.cos(k * 2.4) * out, Math.sin(k * 2.4) * out];
		const [c, s] = [Math.cos(k * 1.7) * HALF_WIDTH, Math.sin(k * 1.7) * HALF_WIDTH];
		positions.set([x - c, 0, z - s, x + c, 0, z + s, x + s * 8, HEIGHT, z - c * 8], k * 9);
		normals.set([0, 1, 0, 0, 1, 0, 0, 1, 0], k * 9);
		// Both windings, so each blade shows from both sides with its normal still up.
		indices.set([k * 3, k * 3 + 1, k * 3 + 2, k * 3, k * 3 + 2, k * 3 + 1], k * 6);
	}
	const field = scene.createInstances(
		geometry.fromArrays({ positions, normals, indices, levels: false }),
		SIDE * SIDE,
		{ material: ground, castShadows: false },
	);
	for (let k = 0; k < SIDE * SIDE; k++) {
		field.positions.set([((k % SIDE) - SIDE / 2) * STEP, 0, Math.floor(k / SIDE) * STEP], k * 3);
		field.scales.set([1, 1, 1], k * 3);
		field.rotations.set([0, 0, 0, 1], k * 4);
	}
	field.markDirty();
});
