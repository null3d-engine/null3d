// A lit window behind the camera lights a white wall only through the probe grid. The room has
// no ambient, hemisphere or directional light and an environment of zero radiance, so the wall is
// black without the grid. ?off draws it without a grid, ?live bakes a live bounce grid whose fixed
// emissive bounce must stay lit while the white-sky bounce is scaled to zero. ?bounce turns the
// screen's bounce light on. ?later adds a floor outside the grid's box: the grid gives it no light,
// so only screen-space bounce light from the lit wall can light it. ?instanced draws the wall and
// window as one two-material prefab batch through createInstances, and ?instancedSame draws the
// window as two parts sharing one material; ?lamp darkens the window and adds a point light with
// castShadows off, and ?block places a small blocker between the light and the wall outside the
// camera's view.
import { bakeProbes, defineSketch, type InstanceBatch, type QueryTarget } from '@null3d/engine';
import { boxPrimitive, GltfBuilder } from '../lib/gltf-files';

const params = new URLSearchParams(import.meta.url.split('?')[1] ?? '');
const WALL = [0.8, 0.8, 0.8] as const;

const addressOf = (bytes: Uint8Array) =>
	URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }));

/** A two-material prefab: white wall and glowing window, or a two-part batch sharing one glow. */
function prefab(sameMaterial: boolean, dark: boolean): Uint8Array {
	const b = new GltfBuilder();
	b.uses('KHR_materials_emissive_strength');
	b.uses('KHR_materials_specular');
	const glow = b.material({
		name: 'window',
		pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1], roughnessFactor: 1, metallicFactor: 0 },
		emissiveFactor: [1, 0.686, 0.392],
		extensions: { KHR_materials_emissive_strength: { emissiveStrength: dark ? 0 : 4 } },
	});
	if (sameMaterial) {
		const panel = b.mesh([boxPrimitive(b, glow, 1)], 'panel');
		b.node({
			name: 'Left',
			mesh: panel,
			translation: [-1.05, 1.5, 2.6],
			scale: [1.9, 2.2, 0.1],
		});
		b.node({
			name: 'Right',
			mesh: panel,
			translation: [1.05, 1.5, 2.6],
			scale: [1.9, 2.2, 0.1],
		});
		return b.glb();
	}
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
		const instancedSame = params.has('instancedSame');
		const dark = params.has('dark');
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
		const window =
			instanced || instancedSame
				? undefined
				: scene.createMesh({
						mesh: geometry.box({ width: 4, height: later ? 3.5 : 2.2, depth: 0.1 }),
						material: params.has('lamp')
							? white
							: materials.standard({
									color: '#000000',
									roughness: 1,
									specularIntensity: 0,
									emissive: '#ffd8a8',
									emissiveIntensity: dark ? 0 : 4,
								}),
						position: [0, later ? 2.5 : 1.5, 2.6],
					});
		let batch: InstanceBatch | undefined;
		if (instanced) {
			const prefabModel = await assets.loadGltf(addressOf(prefab(false, dark)));
			batch = scene.createInstances(prefabModel, 1);
		}
		if (instancedSame) {
			const prefabModel = await assets.loadGltf(addressOf(prefab(true, dark)));
			batch = scene.createInstances(prefabModel, 1);
		}
		if (params.has('lamp'))
			scene.createPointLight({
				position: [5, 1.5, 1],
				color: '#ffffff',
				intensity: 40,
				range: 14,
				castShadows: false,
			});
		if (params.has('block'))
			scene.createMesh({
				mesh: geometry.box({ width: 0.6, height: 2, depth: 0.2 }),
				material: white,
				position: [3.5, 1.5, 1.5],
				castShadows: false,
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
				object === wall ||
				object === batch ||
				(params.has('lamp') && object === window) ||
				(floor !== undefined && object === floor)
					? WALL
					: ([0, 0, 0] as const),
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
