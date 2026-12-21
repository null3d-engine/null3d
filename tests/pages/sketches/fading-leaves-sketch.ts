// A few cards drawn with the demos' plant material, cut out by their color map and inside the band
// where one level of detail hands over to the next. They hold their values by row, as a forest's
// plants do. The sun casts shadows and the bloom takes the scene's light unlimited, so the engine
// builds the same shader that a game's leaves get.
import { defineSketch } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { createSway } from '../../../examples/lib/sway';

/** The camera's distance from the cards, and the distance at which their level switches. */
const DISTANCE = 6;
const COPIES = 3;

export default defineSketch((ctx) => {
	const { scene, geometry, post, textures } = ctx;
	scene.setBackground('#26333d');
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 60,
		position: [0, 1, DISTANCE],
		target: [0, 1, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({
		direction: [-0.5, -1, -0.5],
		intensity: 3,
		castShadows: true,
		shadow: { cascades: 1, mapSize: 512, distance: 20 },
	});
	scene.createAmbientLight({ intensity: 0.4 });
	post.set({ bloom: { intensity: 0.1, threshold: 1 } });
	const card = (segments: number) =>
		geometry.plane({ width: 1.4, height: 2, widthSegments: segments, heightSegments: segments });
	const near = card(4);
	near.setLevels([{ mesh: card(1), distance: DISTANCE }]);
	const sway = createSway(ctx, { wind: createWind(ctx, { camera, box: 32, grid: 32 }) });
	// Every second column of the map is clear, so the mask has something to cut.
	const map = textures.fromData({
		width: 4,
		height: 1,
		data: new Uint8Array([90, 150, 60, 255, 0, 0, 0, 0, 90, 150, 60, 255, 0, 0, 0, 0]),
	});
	const leaves = scene.createInstances(near, COPIES, {
		material: sway.material({ map, cutout: true, sway: 0.02, vertexColors: false }),
		values: true,
		castShadows: true,
		receiveShadows: true,
	});
	for (let row = 0; row < COPIES; row++) {
		leaves.positions.set([(row - 1) * 1.6, 1, 0], row * 3);
		leaves.values?.set([1, 1, 1, 1], row * 4);
	}
	leaves.markDirty();
	return { onUpdate: () => sway.update() };
});
