// A tall post, a hanging slab and a box on a floor, under a sun that arrives late. The setup waits
// for the sun's angular size on a channel, and the message `sun` changes the size during play.
import { defineSketch } from '@null3d/engine';

/** The channel on which the sketch says that it waits, and gets the sun's first angular size. */
export const SUN_CHANNEL = 'null3d-soft-switch';
/** The soft shadow samples that the address asks for, or the default. */
const SAMPLES = new URL(import.meta.url).searchParams.get('samples') === '16' ? 16 : 24;

export default defineSketch(async ({ scene, materials, geometry, quality, page }) => {
	const channel = new BroadcastChannel(SUN_CHANNEL);
	const first = await new Promise<number>((resolve) => {
		channel.onmessage = ({ data }) => {
			if (typeof data === 'number') resolve(data);
		};
		channel.postMessage('ready');
	});
	channel.close();
	quality.set({ farCascadeInterval: 1, softShadowSamples: SAMPLES });
	scene.setBackground('#9fb4c8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 200,
			position: [0, 6, 14],
			target: [0, 0, 0],
		}),
	);
	const shadow = (angularSize: number) => ({ contactDistance: 0, distance: 50, angularSize });
	const sun = scene.createDirectionalLight({
		direction: [-0.7, -0.5, -0.1],
		intensity: 3,
		castShadows: true,
		shadow: shadow(first),
	});
	scene.createAmbientLight({ intensity: 0.4 });
	const material = materials.standard({ color: '#cfcac0', roughness: 0.9 });
	const place = (size: [number, number, number], position: [number, number, number]) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material,
			position,
			castShadows: true,
			receiveShadows: true,
		});
	place([100, 0.2, 100], [0, -0.1, 0]);
	place([1, 9, 1], [6, 4.5, 0]);
	place([2, 0.2, 2], [3, 5, 3]);
	place([1, 1, 1], [0, 0.5, 4]);
	page.onMessage((name, data) => {
		if (name === 'sun') sun.setShadow(shadow(data as number));
	});
});
