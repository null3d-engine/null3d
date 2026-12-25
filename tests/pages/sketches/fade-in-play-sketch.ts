// A red sphere with a distance band, alone before a black background. It stands just before its
// band's start, where it draws nothing, until the page's 'cross' message: `move` moves it into the
// band's fade, and `add` adds a sphere of the same mesh and material there. The sketch posts once
// the sphere stands in the fade, with whether the settings fade a band's edges.
import { defineSketch } from '@null3d/engine';
import { CROSS_MESSAGE, CROSSED_MESSAGE } from '../../lib/fade-in-play-checks';

/** The band's start and end, in metres from the camera to the sphere's nearest point. */
const BAND = [12, 30] as const;
/** The sphere's nearest point as a share of the band's start: before it, and inside its fade. */
const BEFORE = 0.9;
const IN_FADE = 1.03;
const RADIUS = 1;

export default defineSketch(({ scene, geometry, materials, page, quality }) => {
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 1 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 0], target: [0, 0, -1] }),
	);
	const mesh = geometry.sphere({ radius: RADIUS });
	const material = materials.unlit({ color: '#ff2020' });
	const at = (share: number): [number, number, number] => [0, 0, -(BAND[0] * share + RADIUS)];
	const sphere = scene.createMesh({ mesh, material, position: at(BEFORE), dynamic: true });
	sphere.setDrawRange(BAND[0], BAND[1]);
	page.onMessage((name, data) => {
		if (name !== CROSS_MESSAGE) return;
		if (data === 'add') {
			scene.createMesh({ mesh, material, position: at(IN_FADE) }).setDrawRange(BAND[0], BAND[1]);
		} else {
			sphere.setPosition(...at(IN_FADE));
		}
		page.post(CROSSED_MESSAGE, quality.settings.lodFade);
	});
});
