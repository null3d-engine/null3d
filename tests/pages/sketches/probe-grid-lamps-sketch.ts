// A lit window behind the camera lights a white wall only through the probe grid. The room has
// no ambient, hemisphere or directional light and an environment of zero radiance, so the wall is
// black without the grid. ?live bakes a live bounce grid, whose fixed emissive bounce must stay lit
// while the white-sky bounce is scaled to zero. ?bounce turns the screen's bounce light on. ?later
// adds a floor outside the grid's box: the grid gives it no light, so only screen-space bounce light
// from the lit wall can light it. ?instanced draws the wall and window as one two-material prefab
// batch through createInstances. ?dim lets the baked window give a quarter of its light.
import { bakeProbes, defineSketch, type InstanceBatch, type QueryTarget } from '@null3d/engine';
import { boxPrimitive, GltfBuilder } from '../lib/gltf-files';

const params = new URLSearchParams(import.meta.url.split('?')[1] ?? '');
const WALL = [0.8, 0.8, 0.8] as const;

const addressOf = (bytes: Uint8Array) =>
	URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }));

/** A two-material prefab: a white wall and a glowing window. */
function prefab(): Uint8Array {
	const b = new GltfBuilder();
	b.uses('KHR_materials_emissive_strength');
	b.uses('KHR_materials_specular');
	const glow = b.material({
		name: 'window',
		pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1], roughnessFactor: 1, metallicFactor: 0 },
		emissiveFactor: [1, 0.686, 0.392],
		extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4 } },
	});
	const white = b.material({
		name: 'wall',
		pbrMetallicRoughness: {
			baseColorFactor: [0.43, 0.43, 0.43, 1],
			roughnessFactor: 1,
			metallicFactor: 0,
		},
		extensions: { KHR_materials_specular: { specularFactor: 0 } },
	});
	const wall = b.mesh([boxPrimitive(b, white, 1)], 'wall');
	const window = b.mesh([boxPrimitive(b, glow, 1)], 'window');
	b.node({ name: 'Wall', mesh: wall, translation: [0, 1.5, -2], scale: [8, 5, 0.2] });
	b.node({ name: 'Window', mesh: window, translation: [0, 1.5, 2.6], scale: [4, 2.2, 0.1] });
	return b.glb();
}

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const later = params.has('later');
		const instanced = params.has('instanced');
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
		const wall = instanced
			? undefined
			: scene.createMesh({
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
		if (!instanced)
			scene.createMesh({
				mesh: geometry.box({ width: 4, height: later ? 3.5 : 2.2, depth: 0.1 }),
				material: materials.standard({
					color: '#000000',
					roughness: 1,
					specularIntensity: 0,
					emissive: '#ffd8a8',
					emissiveIntensity: 4,
				}),
				position: [0, later ? 2.5 : 1.5, 2.6],
			});
		let batch: InstanceBatch | undefined;
		if (instanced) {
			const prefabModel = await assets.loadGltf(addressOf(prefab()));
			batch = scene.createInstances(prefabModel, 1);
		}

		const grid = bakeProbes(scene, {
			box: later
				? { min: [-3, 2.5, -1.7], max: [3, 3.5, 2.3] }
				: { min: [-3, 0.5, -1.7], max: [3, 2.9, 2.3] },
			spacing: 1,
			samples: 128,
			liveBounce: params.has('live'),
			// One bounce, so the wall takes the window's light alone.
			bounces: 1,
			albedo: (object: QueryTarget | null) =>
				object === wall || object === batch || (floor !== undefined && object === floor)
					? WALL
					: ([0, 0, 0] as const),
		}).finish();
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
			lampIntensity: params.has('dim') ? 0.25 : 1,
		});
		return {};
	},
);
