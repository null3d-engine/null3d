// A calm sea from straight above, over an even slope that falls from one meter deep at the left edge
// of the bed to forty at the right. The sea scatters a blue of its own. `?bed=red` paints the bed red
// in place of white, so a test can tell where the water still shows it. `?light=` sets the strength
// of the only light, 2 by default. `?look=screen` keeps the engine's own tone curve, and gives the
// bed the color of sand and the water a turquoise tint, as a bay has them. `?view=below` looks up at
// the sky and a white panel through the surface of that bay instead. `?flat=` lays a white bed at one
// depth in meters, under water with the add-on's own tint, and `?foam=on` breaks thin foam over all
// of the sea. `?view=swim` looks along the add-on's own waves with the eye a hand's width above the
// still sea, where a wave stands higher than the eye two seconds in. `?body=off` leaves the water's
// own color out.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const red = params.get('bed') === 'red';
const screen = params.get('look') === 'screen';
const below = params.get('view') === 'below';
const swim = params.get('view') === 'swim';
const bay = screen || below || swim;
const flat = Number(params.get('flat') ?? (below || swim ? 20 : 0));

export default defineSketch((ctx) => {
	const { scene, geometry, materials, post } = ctx;
	scene.setBackground(below || swim ? '#87a9c4' : '#000000');
	if (!screen) post.set({ toneMapping: 'none' });
	scene.createAmbientLight({ color: '#ffffff', intensity: Number(params.get('light') ?? 2) });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: swim ? 0.1 : 1,
		far: 500,
		position: [0, swim ? 0.1 : below ? -6 : 60, 0],
		target: [0, 0, swim ? -20 : -0.01],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: flat
				? [-40, -flat, -60, -40, -flat, 60, 40, -flat, 60, 40, -flat, -60]
				: [-40, -1, -60, -40, -1, 60, 40, -40, 60, 40, -40, -60],
			normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
			indices: [0, 1, 2, 0, 2, 3],
		}),
		material: materials.standard({
			color: screen ? '#d9c39a' : red ? '#ff0000' : '#ffffff',
			roughness: 1,
		}),
	});
	// A white panel over half of the sky, higher than the mirror's camera stands, so only the light
	// that comes through the surface can show it.
	if (below)
		scene.createMesh({
			mesh: geometry.box({ width: 60, height: 0.1, depth: 80 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [30, 30, 0],
		});
	const ocean = createOcean(ctx, {
		camera,
		// The add-on's own waves stand above a swimmer's eye. Every other view takes a calm sea.
		...(swim
			? {}
			: {
					bands: [
						{ tile: 200, height: 0.02, wind: 5, direction: 0, seed: 1 },
						{ tile: 40, height: 0.01, wind: 4, direction: 0.4, seed: 2 },
					],
				}),
		...(params.get('foam') === 'on' ? { foam: 0.002 } : {}),
		...(params.get('body') === 'off'
			? {}
			: {
					body: {
						color: bay || flat ? [0.03, 0.06, 0.105] : [0.02, 0.1, 0.25],
						distance: 8,
					},
				}),
		material: {
			color: '#ffffff',
			...(flat && !bay
				? {}
				: { attenuationColor: bay ? '#38b9e4' : '#ffffff', attenuationDistance: 12 }),
		},
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
