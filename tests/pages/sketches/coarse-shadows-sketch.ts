// Coarse smooth-shaded rings near point lights that cast shadows. On the left, a jade ring of 12 by
// 24 faces lets the light of a point light 2 cm behind it through to the camera's side, and a small
// cube between the two throws a shadow that shows through. On the right, an opaque ring of the same
// faces takes a point light 2 cm in front of it, and a box stands on the floor beside it. The side
// that a light shines through is the side of the mesh that the light's shadow holds, so it must not
// shadow itself, face by face. ?sun lights the scene with a sun from behind and above in place of
// the point lights, which shines through the jade ring, with the cube and the box moved into its
// light, and casts the box's shadow forward. ?off turns the shadows off, and ?dense draws both rings with 8
// times the faces each way.
import { defineSketch } from '@null3d/engine';
import {
	BOX,
	CAMERA,
	CUBE,
	FLOOR_TOP,
	FRONT,
	FRONT_LIGHT,
	RING,
	RING_FACES,
	SUN_BOX,
	SUN_CUBE,
	SUN_DIRECTION,
	THROUGH,
	THROUGH_LIGHT,
} from './coarse-shadows-scene.ts';

const query = new URL(import.meta.url).searchParams;
const SHADOWS = !query.has('off');
const DENSE = query.has('dense') ? 8 : 1;
const SUN = query.has('sun');

export default defineSketch(({ scene, materials, geometry, quality }) => {
	quality.set({ shadowFilter: 5 });
	scene.setBackground('#06080a');
	const camera = scene.createPerspectiveCamera({ ...CAMERA, near: 0.01, far: 10 });
	scene.setActiveCamera(camera);
	scene.createAmbientLight({ intensity: 0.02 });
	const ring = geometry.torus({
		radius: RING.radius,
		tube: RING.tube,
		radialSegments: RING_FACES[0] * DENSE,
		tubularSegments: RING_FACES[1] * DENSE,
	});
	const both = { castShadows: true, receiveShadows: true };
	// The scene is a few centimeters across, so its lights take biases of about a texel of their
	// tiles at the box: the defaults, in meters, would lift the box's shadow off its base.
	const light = (position: readonly [number, number, number]) => {
		if (SUN) return;
		scene.createPointLight({
			position,
			color: '#ffd9a8',
			intensity: 0.05,
			range: 1,
			castShadows: SHADOWS,
			shadow: { bias: 0.0002, normalBias: 0.0002 },
		});
	};
	// The sun's contact shadows would close a gap at the box's base on their own, so the view
	// leaves them out and measures the shadow map alone.
	if (SUN)
		scene.createDirectionalLight({
			direction: SUN_DIRECTION,
			color: '#ffd9a8',
			intensity: 3,
			castShadows: SHADOWS,
			shadow: { contactDistance: 0 },
		});
	scene.createMesh({
		mesh: ring,
		material: materials.standard({
			color: '#0f4a2a',
			roughness: 0.6,
			diffuseTransmission: 0.6,
			diffuseTransmissionColor: '#4fd88a',
		}),
		position: THROUGH,
		...both,
	});
	light(THROUGH_LIGHT);
	scene.createMesh({
		mesh: geometry.box({ width: CUBE.size, height: CUBE.size, depth: CUBE.size }),
		material: materials.standard({ color: '#202020' }),
		position: SUN ? SUN_CUBE : CUBE.position,
		...both,
	});
	scene.createMesh({
		mesh: ring,
		material: materials.standard({ color: '#c8b8a0', roughness: 0.7 }),
		position: FRONT,
		...both,
	});
	light(FRONT_LIGHT);
	scene.createMesh({
		mesh: geometry.box({ width: 0.4, height: 0.01, depth: 0.2 }),
		material: materials.standard({ color: '#7a7066' }),
		position: [0, FLOOR_TOP - 0.005, 0],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.box({ width: BOX.size, height: BOX.size, depth: BOX.size }),
		material: materials.standard({ color: '#a05a40' }),
		position: SUN ? SUN_BOX : BOX.position,
		...both,
	});
});
