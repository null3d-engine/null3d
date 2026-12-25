// Two see-through red panes that lie a little over calm water, one nearer than the middle of the
// water and one further off, and a green pane under its surface. The water is a lake, and
// `?water=ocean` makes it the open sea. `?under` takes the camera under the surface.
import { defineSketch } from '@null3d/engine';
import { createOcean, createWater } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const sea = params.get('water') === 'ocean';
const under = params.has('under');

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#8090a0');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#808080', intensity: 2 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 200,
		position: under ? [0, -1.5, 6] : [0, 3, 9],
		target: under ? [0, -0.2, 0] : [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const pane = geometry.box({ width: 3, height: 0.02, depth: 3 });
	const glass = (color: string) =>
		materials.unlit({ color, opacity: 0.6, alphaMode: 'blend', depthWrite: false });
	const red = glass('#ff0000');
	for (const z of [3, -5]) scene.createMesh({ mesh: pane, material: red, position: [0, 0.2, z] });
	scene.createMesh({ mesh: pane, material: glass('#00ff00'), position: [0, -0.5, -0.5] });
	const water = sea
		? createOcean(ctx, {
				camera,
				bands: [
					{ tile: 200, height: 0.01, wind: 3, direction: 0, seed: 1 },
					{ tile: 24, height: 0.01, wind: 3, direction: 0, seed: 2 },
				],
			})
		: createWater(ctx, {
				camera,
				shapes: {
					kind: 'lake',
					shore: [
						[-20, -20],
						[20, -20],
						[20, 20],
						[-20, 20],
					],
					depth: 3,
					shoreWidth: 0.5,
					bed: () => 3,
				},
				ripple: 0,
				waveAmplitude: 0,
			});
	return {
		onUpdate() {
			water.update();
		},
	};
});
