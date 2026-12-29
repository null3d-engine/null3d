// A long floor beside a wall, seen from above, under an even sky. The box of a light probe grid
// covers the left half of the floor and ends in the middle of the picture. The wall runs on.
//
// ?grid=live and ?grid=plain bake a grid with and without a live bounce. ?grid=closed takes the sky
// out of the plain grid's probes, as in a closed room. Without ?grid, the environment lights the
// floor alone. ?metal makes the floor a smooth metal.
import { bakeProbes, defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** The layer of what the bake counts. */
const SURROUNDINGS = 1;

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const [width, height] = [64, 32];
		const data = new Float32Array(width * height * 3).fill(0.4);
		const environment = await assets.environmentFromData({ width, height, data });
		scene.setEnvironment(environment);
		scene.setBackground('#000000');
		quality.set({ contactShadowSteps: 0, bounceRays: 0 });
		post.set({ toneMapping: 'none' });
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 50, position: [0, 12, 3], target: [0, 0, 0] }),
		);
		const matte = { roughness: 1, specularIntensity: 0 };
		const floor = scene.createMesh({
			mesh: geometry.box({ width: 60, height: 2, depth: 20 }),
			material: materials.standard(
				params.has('metal')
					? { color: [1, 1, 1], metalness: 1, roughness: 0.05 }
					: { color: [0.5, 0.5, 0.5], ...matte },
			),
			position: [0, -1, 0],
		});
		scene.createMesh({
			mesh: geometry.box({ width: 60, height: 6, depth: 2 }),
			material: materials.standard({ color: [0.2, 0.2, 0.2], ...matte }),
			position: [0, 3, -2],
		});
		const kind = params.get('grid');
		if (kind === null) return {};
		const grid = bakeProbes(scene, {
			box: { min: [-14, 0.5, -4], max: [0, 6.5, 4] },
			samples: 256,
			distance: 100,
			layers: SURROUNDINGS,
			liveBounce: kind === 'live',
			// One bounce, so this picture holds what the page shows and not the light of later bounces.
			bounces: 1,
			environment,
			albedo: (object) => (object === floor ? [0.5, 0.5, 0.5] : [0.2, 0.2, 0.2]),
		}).finish();
		if (kind === 'closed') grid.skyVisibility.fill(0);
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		return {};
	},
);
