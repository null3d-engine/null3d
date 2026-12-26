// A room open at the front, with a red wall at the left, a green wall at the right and a white
// floor, in the dark: no environment light and a black background. One point light hangs over the
// floor. On the page's 'light' message the light turns on, and the colored walls bounce red and
// green onto the floor, which the bounce light's verdict finds to show. On 'dark' it turns off, and
// the room holds no light to bounce, which the verdict finds negligible. The sketch answers each
// message with the same name. Compatibility mode's presets stop at Medium, which draws no bounce
// light, so the sketch asks for High's.
import { defineSketch } from '@null3d/engine';

/** The point light's intensity while it is on. */
const ON = 60;
/** High's bounce rays, which the sketch asks for at any preset. */
const BOUNCE_RAYS = 4;

export default defineSketch(({ scene, materials, geometry, page, quality }) => {
	quality.set({ bounceRays: BOUNCE_RAYS });
	scene.setEnvironment(null);
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 55, position: [0, 2.1, 6.2], target: [0, 0.9, -0.4] }),
	);
	const box = (color: string, size: [number, number, number], position: [number, number, number]) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: materials.standard({ color, roughness: 0.9 }),
			position,
		});
	box('#cccccc', [6, 0.2, 6], [0, -0.1, 0]);
	box('#cccccc', [6, 3, 0.2], [0, 1.5, -3.1]);
	box('#d90f0d', [0.2, 3, 6], [-3.1, 1.5, 0]);
	box('#0db81a', [0.2, 3, 6], [3.1, 1.5, 0]);
	const light = scene.createPointLight({ position: [0, 2.6, 0], intensity: 0, range: 12 });
	page.onMessage((name) => {
		if (name !== 'light' && name !== 'dark') return;
		light.setIntensity(name === 'light' ? ON : 0);
		page.post(name, null);
	});
	return {};
});
