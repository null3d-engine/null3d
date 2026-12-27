// Capsule shadows' test scene: a floor lit by ambient light, with one upright capsule standing on
// it. ?capsules gives the capsule; without it the scene has none. ?sun lights the scene with a sun
// alone and no ambient light, so the patch has no sky light to darken. ?wall stands a wall in front
// of the capsule, which the capsule's box covers but which faces away from the capsule. ?high lifts
// the capsule far above the floor, out of the floor's reach. ?strength= sets the strength. ?at=
// gives the capsule's bottom end height, or `radius` for a sphere resting on the floor; ?near= moves
// it toward the wall. ?body adds
// a low slab under the capsule, like a person's shoes. ?sheet adds a blended sheet beside the
// capsule, which must draw the same with and without it. ?ao turns ambient occlusion on, with an
// optional ?intensity= for its strength, and ?bounce turns on bounce light and contact shadows.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const CAPSULES = params.has('capsules');
const SUN = params.has('sun');
const WALL = params.has('wall');
const HIGH = params.has('high');
const BODY = params.has('body');
const SHEET = params.has('sheet');
const AO = params.has('ao');
const BOUNCE = params.has('bounce');
const STRENGTH = params.get('strength');
const INTENSITY = params.get('intensity');
const NEAR = Number(params.get('near') ?? 0);
/** The capsule's radius in meters. */
const RADIUS = 0.25;
/** The capsule's bottom end: the floor or the radius above it, so its end sphere rests on it. */
const BOTTOM = params.get('at') === 'radius' ? RADIUS : Number(params.get('at') ?? 0.3);

/** The capsule's seven numbers, with its bottom end at `y` and its axis at `z`. */
function bodyAt(y: number, z = NEAR): Float64Array {
	return Float64Array.of(0, y, z, 0, y + 1.05, z, RADIUS);
}

export default defineSketch(({ scene, materials, geometry, quality, post }) => {
	quality.set({
		governor: false,
		bounceRays: BOUNCE ? 4 : 0,
		contactShadowSteps: BOUNCE ? 8 : 0,
		...(AO && { aoScale: 0.5 }),
	});
	if (AO)
		post.set({
			ao: {
				radius: 0.8,
				scale: 2,
				...(INTENSITY !== null && { intensity: Number(INTENSITY) }),
			},
		});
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
	if (BODY) {
		scene.createMesh({
			mesh: geometry.box({ width: 0.3, height: 0.08, depth: 0.3 }),
			material: materials.standard({ color: '#a08070', roughness: 1, metalness: 0 }),
			position: [0, 0.04, 0],
		});
	}
	if (SHEET) {
		scene.createMesh({
			mesh: geometry.box({ width: 1.0, height: 1.0, depth: 0.05 }),
			material: materials.standard({ color: '#e8554e', opacity: 0.55, alphaMode: 'blend' }),
			position: [-1.2, 1.2, 2.8],
		});
	}
	if (STRENGTH !== null) scene.setCapsuleShadowStrength(Number(STRENGTH));
	if (CAPSULES) scene.setCapsuleShadows(bodyAt(HIGH ? 7 : BOTTOM));
});
