// A small lit scene whose setup awaits two texture loads, a PNG file and a KTX2 file, before it
// builds the scene. Its start therefore takes every step that the readiness marks name: the decodes
// end inside the setup, the uploads after it, and the first frame waits for them. Like the empty
// sketch, it counts its updates and its largest step, reports them when the page asks, and sends a
// message during setup. The files' addresses come from the sketch module's own, so a production
// build ships them. With `later` in the module's query, the setup also starts a texture load in a
// later residency group, 'detail', which it does not await: the first frame does not wait for that
// texture, and a third box shows it once it lands.
import { defineSketch } from '@null3d/engine';

const PICTURE = new URL('../assets/textures/quadrants.png', import.meta.url);
const COMPRESSED = new URL('../assets/textures/quarters-uastc.ktx2', import.meta.url);
/**
 * The later group's picture: a file of more than 4 KB, which a production build ships as a file of
 * its own rather than inline, so a test can hold its request.
 */
const DETAIL = new URL('../assets/textures/budget-checker.png', import.meta.url);
/** True when the setup also loads the later group's texture. */
const LATER = new URL(import.meta.url).searchParams.has('later');

export default defineSketch(async ({ scene, materials, geometry, assets, page, time }) => {
	let updates = 0;
	let largestStep = 0;
	page.post('setup');
	page.onMessage((name) => {
		if (name === 'count')
			page.post('count', { updates, largestStep, frame: time.frame, now: time.now });
	});
	const detail = LATER ? assets.loadTexture(DETAIL, { group: 'detail' }) : undefined;
	const [picture, compressed] = await Promise.all([
		assets.loadTexture(PICTURE),
		assets.loadTexture(COMPRESSED),
	]);
	scene.setBackground('#8fb4d8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 2, 5], target: [0, 0.5, 0] }),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.4 });
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 2 });
	const box = geometry.box({ width: 1, height: 1, depth: 1 });
	scene.createMesh({
		mesh: box,
		material: materials.standard({ map: picture, roughness: 0.6 }),
		position: [-0.8, 0.5, 0],
	});
	scene.createMesh({
		mesh: box,
		material: materials.standard({ map: compressed, roughness: 0.6 }),
		position: [0.8, 0.5, 0],
	});
	void detail?.then((map) =>
		scene.createMesh({
			mesh: box,
			material: materials.standard({ map, roughness: 0.6 }),
			position: [0, 1.7, -1],
		}),
	);
	return {
		onUpdate(dt) {
			updates++;
			largestStep = Math.max(largestStep, dt);
		},
	};
});
