// Capsule shadows' test scene: a plain floor lit by ambient light alone, with one upright capsule
// standing on it. ?capsules gives the capsule; without it the scene has none. ?sun lights the scene
// with a sun alone and no ambient light, so the patch has no sky light to darken. ?wall stands a
// wall right in front of the capsule, which the capsule's box covers but which faces away from the
// capsule. ?high lifts the capsule far above the floor, out of the floor's reach. ?strength= sets
// the strength. ?move moves the capsule sideways each frame, to show a moved patch.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const CAPSULES = params.has('capsules');
const SUN = params.has('sun');
const WALL = params.has('wall');
const HIGH = params.has('high');
const STRENGTH = params.get('strength');

/** The capsule's seven numbers, with its bottom at `y`. */
function bodyAt(y: number): Float64Array {
	return Float64Array.of(0, y, 0, 0, y + 1.05, 0, 0.25);
}

export default defineSketch(({ scene, materials, geometry, quality }) => {
	quality.set({ governor: false, bounceRays: 0, contactShadowSteps: 0 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: HIGH ? [0, 10, 10] : [0, 2.6, 4.2],
			target: HIGH ? [0, 3.5, 0] : [0, 0.4, 0.4],
			near: 0.1,
			far: 100,
		}),
	);
	if (SUN) {
		scene.createDirectionalLight({ direction: [-0.6, -1, -0.8], color: '#ffffff', intensity: 3 });
	} else {
		scene.createAmbientLight({ color: '#ffffff', intensity: 1 });
	}
	scene.createMesh({
		mesh: geometry.box({ width: 30, height: 0.2, depth: 30 }),
		material: materials.standard({ color: '#c0c0c0', roughness: 1, metalness: 0 }),
		position: [0, -0.1, 0],
	});
	if (WALL) {
		scene.createMesh({
			mesh: geometry.box({ width: 6, height: 4, depth: 0.2 }),
			material: materials.standard({ color: '#c06040', roughness: 1, metalness: 0 }),
			position: [0, 2, 1],
		});
	}
	if (STRENGTH !== null) scene.setCapsuleShadowStrength(Number(STRENGTH));
	if (CAPSULES) scene.setCapsuleShadows(bodyAt(HIGH ? 7 : 0.3));
});
