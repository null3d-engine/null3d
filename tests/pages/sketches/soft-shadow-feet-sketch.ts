// The feet of things that stand in full shade, under a sun with an angular size: a row of boxes
// close behind each other, a box and a post under a roof of leaves, and stairs beside a wall. A low
// curb, flat stones and cobbles lie in full sun beside them. The sun is the only light, so shade is
// black. ?angle= sets the sun's angular size in radians, and ?mapSize= the texels on each side of a
// cascade. ?hero=1 shades the whole view through the sun's hero shadow, whose box is wide enough to
// make its texels as coarse as a cascade's. ?edge= hangs a slab high over the flat stones, whose wide
// soft edge falls across them, and ?edge=bare takes the stones away.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

export default defineSketch(({ scene, materials, geometry, quality, post }) => {
	quality.set({
		governor: false,
		shadowFilter: 3,
		softShadowSamples: 24,
		farCascadeInterval: 1,
		bounceRays: 0,
	});
	post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 34,
			near: 0.5,
			far: 60,
			position: [-3.4, 9, 7.6],
			target: [-0.3, 0, 0.1],
		}),
	);
	const sun = scene.createDirectionalLight({
		direction: [0.6, -0.7, 0.2],
		intensity: 2.4,
		castShadows: true,
		shadow: {
			cascades: 1,
			distance: 30,
			mapSize: Number(params.get('mapSize') ?? 2048),
			angularSize: Number(params.get('angle') ?? 0.0093),
		},
	});
	if (params.has('hero')) {
		const all = scene.createGroup();
		all.setBounds([0, 0, 0], 15);
		sun.setHeroShadow(all, 1024);
	}
	const material = materials.standard({ color: '#d0d0d0', roughness: 1 });
	const block = (at: [number, number, number], size: [number, number, number]) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material,
			position: at,
			castShadows: true,
			receiveShadows: true,
		});
	block([0, -0.1, 0], [40, 0.2, 40]);
	for (let k = 0; k < 5; k++) block([k * 1.1 - 4.4, 0.75, -2.2], [0.6, 1.5, 0.8]);
	block([-2.9, 0.3, 0.2], [0.6, 0.6, 0.6]);
	block([-2, 0.6, 0.5], [0.1, 1.2, 0.1]);
	const leaf = geometry.box({ width: 0.34, height: 0.03, depth: 0.26 });
	for (let k = 0; k < 90; k++) {
		const out = Math.sqrt((k + 0.5) / 90) * 1.3;
		scene.createMesh({
			mesh: leaf,
			material,
			position: [
				-5.6 + Math.cos(k * 2.399963) * out,
				3.6 + Math.sin(k * 78.233) * 0.4,
				-0.6 + Math.sin(k * 2.399963) * out,
			],
			castShadows: true,
			receiveShadows: true,
		});
	}
	for (let k = 0; k < 5; k++)
		block([1.4, 0.09 * (k + 1), -0.6 - k * 0.3], [1.6, 0.18 * (k + 1), 0.3]);
	block([0.5, 0.7, -1.1], [0.1, 1.4, 1.9]);
	block([-1.2, 0.06, 2.6], [4, 0.12, 0.15]);
	const edge = params.get('edge');
	if (edge) block([-3.96, 4.5, -0.07], [3, 0.1, 2.4]);
	for (let k = 0; k < 6 && edge !== 'bare'; k++)
		block([0.9 + (k % 3) * 0.5, 0.02, 1 + Math.floor(k / 3) * 0.45], [0.3, 0.05, 0.22]);
	for (let k = 0; k < 40; k++)
		block([-2.2 + (k % 8) * 0.17, 0.015, 1.3 + Math.floor(k / 8) * 0.17], [0.13, 0.05, 0.13]);
});
