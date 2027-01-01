// One rectangle or tube light over a matte floor, with the floor smooth or rough. ?rough=0 or 1
// sets the floor's roughness, ?kind=rect or tube the light's shape, and ?side=near, far or
// overhead where the light stands relative to the camera. The floor has no shine, so the pixels
// show the diffuse rule alone: a rough floor is brighter than a smooth one when the light is on
// the camera's side of the surface normal, darker when it is on the other side, and about equal
// for a wide light overhead. ?spec=1 gives the floor a dielectric specular layer. ?view=grazing
// moves the camera low across the floor, where that layer reflects more of the light and the
// diffuse part loses its reflected share.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const rough = params.get('rough') === '1';
const kind = params.get('kind') === 'tube' ? 'tube' : 'rect';
const side = params.get('side') ?? 'near';
const spec = params.get('spec') === '1';
const grazing = params.get('view') === 'grazing';

export default defineSketch(({ scene, materials, geometry, post, quality }) => {
	post.set({ toneMapping: 'none', exposure: 1 });
	quality.set({ bounceRays: 0, contactShadowSteps: 0 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: grazing ? [0, 0.4, 8] : [0, 5, 8],
			target: [0, 0, 0],
		}),
	);
	const floor = scene.createMesh({
		mesh: geometry.plane({ width: 100, height: 100 }),
		material: materials.standard({
			color: [0.8, 0.8, 0.8],
			roughness: rough ? 1 : 0.05,
			specularIntensity: spec ? 1 : 0,
		}),
	});
	floor.setRotationEuler(-Math.PI / 2, 0, 0);
	const colour = { color: '#ffffff', range: 30 };
	if (side === 'overhead') {
		if (kind === 'tube') {
			scene.createTubeLight({
				...colour,
				position: [0, 4, 0],
				direction: [1, 0, 0],
				length: 4,
				radius: 0.2,
				intensity: 8,
			});
		} else {
			scene.createRectAreaLight({
				...colour,
				position: [0, 4, 0],
				direction: [0, -1, 0],
				width: 4,
				height: 4,
				intensity: 4,
			});
		}
		return;
	}
	const z = side === 'far' ? -4.5 : 4.5;
	if (kind === 'tube') {
		scene.createTubeLight({
			...colour,
			position: [0, 3.6, z],
			direction: [1, 0, 0],
			length: 4,
			radius: 0.2,
			intensity: 20,
		});
	} else {
		scene.createRectAreaLight({
			...colour,
			position: [0, 3.5, z],
			target: [0, 0, 0],
			width: 3,
			height: 2,
			intensity: 8,
		});
	}
});
