// How far the grass draws and casts its shadows. `tests/image/grass-reach.spec.ts` measures the
// pictures.
//
// A camera high above a field looks straight down, so a distance from it is a circle on the ground.
// ?draw= gives the grass its `drawDistance` and ?shadow= its `shadowDistance`, in meters. The ground
// is red, so that a shadow on it shows apart from the blades. ?map=coarse spreads a small shadow map
// over a wide view, where a tuft is smaller than a texel, and lowers the ground under the grass, so
// that the offset which keeps a surface from shading itself hides no shade.
//
// ?map=wide spreads a large map over a wide view, where a tuft is taller than two texels but would
// be too small to see if the picture had to show the whole of the map.
//
// ?look=far looks down on a patch of grass far away, and ?fov= picks the lens, which sets how many
// pixels a tuft takes.
//
// ?cull=views leaves every tuft to an instance batch, where a compute pass builds the list.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';

const params = new URL(import.meta.url).searchParams;
const FAR = params.get('look') === 'far';
const COARSE = params.get('map') === 'coarse';
const WIDE = params.get('map') === 'wide';
/** The limit that a switch names, or none. */
const limit = (name: string) => (params.has(name) ? Number(params.get(name)) : undefined);

export default defineSketch(async (ctx) => {
	const { scene, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 0.4 });
	scene.createDirectionalLight({
		direction: [-1, -2, 0],
		intensity: 2,
		castShadows: true,
		shadow: COARSE
			? { cascades: 1, mapSize: 256, distance: 400 }
			: { cascades: 1, mapSize: 2048, distance: WIDE ? 100 : 40 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: FAR ? Number(params.get('fov')) : 90,
		near: 0.1,
		far: 1000,
		position: FAR ? [0, 200, 350] : [0, 10, 0.01],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: ctx.geometry.plane({ width: 60, height: 60 }),
		material: ctx.materials.standard({
			color: FAR ? '#000000' : '#ff0000',
			roughness: 1,
			specularIntensity: 0,
		}),
		position: [0, COARSE || WIDE ? -4 : 0, 0],
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0, size: FAR ? 30 : 40 },
		count: 6000,
		seed: 5,
		color: '#4cff4c',
		camera,
		drawDistance: limit('draw'),
		shadowDistance: limit('shadow'),
		compute: params.get('cull') !== 'views',
	});
});
