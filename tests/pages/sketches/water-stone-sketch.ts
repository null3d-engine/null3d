// Two striped pillars in still, clear water over a deep bed that the water's shape describes. One
// breaks the surface, and the other ends under it. The water bends the view of each stripe as far as
// the stripe's own depth asks. The switch `dry` leaves the water out.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';
import { BED, EYE, FOV, PILLARS, STRIPE, TARGET } from './water-stone-scene';

const switches = new URL(import.meta.url).searchParams;

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: FOV,
		near: 0.05,
		far: 100,
		position: EYE,
		target: TARGET,
	});
	scene.setActiveCamera(camera);
	const paint = (color: string) => materials.unlit({ color });
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 0.2, depth: 60 }),
		material: paint('#000040'),
		position: [0, -BED - 0.1, 0],
	});
	const colors = [paint('#ff0000'), paint('#00ff00')];
	for (const { x, z, width, top } of PILLARS)
		for (let k = 0; top - (k + 0.5) * STRIPE > -BED; k++)
			scene.createMesh({
				mesh: geometry.box({ width, height: STRIPE, depth: width }),
				material: colors[k % 2] as (typeof colors)[number],
				position: [x, top - (k + 0.5) * STRIPE, z],
			});
	if (switches.has('dry')) return {};
	const water = createWater(ctx, {
		shapes: {
			kind: 'lake',
			shore: [
				[-20, -20],
				[20, -20],
				[20, 20],
				[-20, 20],
			],
			depth: BED,
			shoreWidth: 0.5,
			bed: () => BED,
		},
		bed: 'shape',
		ripple: 0,
		waveAmplitude: 0,
		material: { attenuationColor: '#ffffff', attenuationDistance: Number.POSITIVE_INFINITY },
	});
	return { onUpdate: () => water.update() };
});
