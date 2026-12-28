// A lit window behind the camera lights a white wall only through the probe grid. The room has
// no ambient, hemisphere or directional light and an environment of zero radiance, so the wall is
// black without the grid. ?off draws it without a grid, ?live bakes a live bounce grid whose fixed
// emissive bounce must stay lit while the white-sky bounce is scaled to zero. ?bounce turns the
// screen's bounce light on. ?later adds a floor outside the grid's box: the grid gives it no light,
// so only screen-space bounce light from the lit wall can light it.
import { bakeProbes, defineSketch, type QueryTarget } from '@null3d/engine';

const params = new URLSearchParams(import.meta.url.split('?')[1] ?? '');
const WALL = [0.8, 0.8, 0.8] as const;

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const later = params.has('later');
		const environment = await assets.builtinEnvironment('room');
		environment.sh.fill(0);
		scene.setEnvironment(environment);
		scene.setBackground('#000000');
		quality.set({ contactShadowSteps: 0, ...(params.has('bounce') ? {} : { bounceRays: 0 }) });
		post.set({ toneMapping: 'none' });
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 55,
				position: later ? [0, 3, 1.8] : [0, 1.5, 1.2],
				target: [0, 1.5, -2],
			}),
		);

		const white = materials.standard({
			color: '#b0b0b0',
			roughness: 1,
			specularIntensity: 0,
		});
		const wall = scene.createMesh({
			mesh: geometry.box({ width: 8, height: later ? 8 : 5, depth: 0.2 }),
			material: white,
			position: [0, later ? 2 : 1.5, -2],
		});
		const floor = later
			? scene.createMesh({
					mesh: geometry.box({ width: 8, height: 0.2, depth: 10 }),
					material: white,
					position: [0, -0.1, 0],
				})
			: undefined;
		scene.createMesh({
			mesh: geometry.box({ width: 4, height: later ? 3.5 : 2.2, depth: 0.1 }),
			material: materials.standard({
				color: '#000000',
				roughness: 1,
				specularIntensity: 0,
				emissive: '#ffd8a8',
				emissiveIntensity: params.has('dark') ? 0 : 4,
			}),
			position: [0, later ? 2.5 : 1.5, 2.6],
		});
		if (params.has('off')) return {};

		const grid = bakeProbes(scene, {
			box: later
				? { min: [-3, 2.5, -1.7], max: [3, 3.5, 2.3] }
				: { min: [-3, 0.5, -1.7], max: [3, 2.9, 2.3] },
			spacing: 1,
			samples: 128,
			liveBounce: params.has('live'),
			albedo: (object: QueryTarget | null) =>
				object === wall || (floor !== undefined && object === floor) ? WALL : ([0, 0, 0] as const),
		}).finish();
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		return {};
	},
);
