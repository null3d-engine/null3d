// One feature whose shader builds load on first use, on a plain ground, for the first-use test:
// ?feature= names it, as the shader manifest's first-use tables do. Each case uses that feature
// alone, so a page downloads that feature's shader file once, for its device's fixed bits. The
// scene keeps every other such feature out: no sun that casts shadows unless the feature needs one,
// and then no contact shadows, which would load ambient occlusion's file on a desktop. The test
// turns off the preset's bounce light too, with ?bounce=off, which would load ambient occlusion's
// file and the frame's color copy. A feature with no case here fails the test, so a new first-use
// table needs a case.
import {
	defineSketch,
	type ShaderOptions,
	type SketchContext,
	type SketchSetup,
	type StandardOptions,
} from '@null3d/engine';
import {
	animateObject,
	createAnimationRig,
	skinObject,
	texCoordsMaterial,
} from '@null3d/engine/internal';
import { createParticles } from '@null3d/particles';
import { CROWD_CLIPS, crowdMesh, crowdRig } from '../lib/crowd-rig';
import { applySketchSwitches } from '../lib/sketch-switches';

const feature = new URL(import.meta.url).searchParams.get('feature') ?? '';

/** A white color map with a soft round cut-out, for the masked, hashed and covered cards. */
function roundCard({ textures }: SketchContext) {
	const size = 16;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
			data.set(
				[230, 230, 230, Math.round(255 * Math.max(0, Math.min(1, (1 - r) * 3)))],
				(y * size + x) * 4,
			);
		}
	return textures.fromData({ width: size, height: size, data, colorSpace: 'srgb' });
}

/** Heights that rise and fall in waves, for the cards that bend or move their surface. */
function waves({ textures }: SketchContext) {
	const size = 32;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const height =
				128 + 100 * Math.sin((x / size) * Math.PI * 4) * Math.cos((y / size) * Math.PI * 4);
			data.set([height, height, height, 255], (y * size + x) * 4);
		}
	return textures.fromData({ width: size, height: size, data, colorSpace: 'linear' });
}

/** A card that the camera faces, with a material of the given alpha options. */
function card(context: SketchContext, alpha: StandardOptions, castShadows = false) {
	const { scene, geometry, materials } = context;
	scene.createMesh({
		mesh: geometry.plane({ width: 1.5, height: 1.5 }),
		material: materials.standard({ map: roundCard(context), ...alpha }),
		position: [0, 1, 0],
		castShadows,
	});
}

/** A sphere whose levels of detail fade between them. */
function fadingLevels({ scene, geometry, materials }: SketchContext) {
	const base = geometry.sphere({ radius: 0.8, widthSegments: 32, heightSegments: 16 });
	base.setLevels([
		{ mesh: geometry.sphere({ radius: 0.8, widthSegments: 12, heightSegments: 6 }), error: 0.02 },
	]);
	scene.createMesh({
		mesh: base,
		material: materials.standard({ color: '#b0c4de' }),
		position: [0, 1, 0],
	});
}

/** One skinned character that plays a clip. */
function skinnedCharacter({ scene, geometry, materials }: SketchContext) {
	const joints = 8;
	const rig = createAnimationRig(scene, crowdRig(joints));
	const dancer = scene.createMesh({
		mesh: geometry.fromArrays(crowdMesh(joints)),
		material: materials.standard({ color: '#e8554e' }),
		position: [0, 0, 0],
	});
	const animator = animateObject(dancer, rig);
	skinObject(dancer, animator);
	animator.play(CROWD_CLIPS[0]);
}

/** A card with one morph target that lifts its top edge. */
function morphedCard({ scene, geometry, materials }: SketchContext) {
	const object = scene.createMesh({
		mesh: geometry.fromArrays({
			positions: new Float32Array([-0.75, 0, 0, 0.75, 0, 0, 0.75, 1.5, 0, -0.75, 1.5, 0]),
			normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
			indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
			morphTargets: { positions: [new Float32Array([0, 0, 0, 0, 0, 0, 0, 0.5, 0, 0, 0.5, 0])] },
		}),
		material: materials.standard({ color: '#9ad2ff' }),
		position: [0, 0.2, 0],
	});
	object.setMorphWeight(0, 0.5);
}

/** A case that joins the sketch: it draws the feature, and may load a file before it does. */
type Case = SketchSetup | ((context: SketchContext) => void);

/** A card that a displacement map moves, with `parallax` or without. */
function displaced(context: SketchContext, parallax: boolean): void {
	const { scene, geometry, materials } = context;
	scene.createMesh({
		mesh: geometry.plane({ width: 1.5, height: 1.5, widthSegments: 32, heightSegments: 32 }),
		material: materials.standard({
			color: '#b8b0a8',
			displacementMap: waves(context),
			displacementScale: 0.15,
			parallax,
		}),
		position: [0, 1, 0],
	});
}

/** The cases, by the shader manifest's names of the features. */
const CASES: Record<string, Case> = {
	ao: ({ post }) => post.set({ ao: {} }),
	bloom: ({ post }) => post.set({ bloom: { intensity: 0.4 } }),
	dof: ({ post }) => post.set({ dof: { focusDistance: 4, aperture: 4 } }),
	motion_blur: ({ post }) => post.set({ motionBlur: {} }),
	exposure: ({ post }) => post.set({ autoExposure: {} }),
	local_exposure: ({ post }) => post.set({ localExposure: {} }),
	// The temporal resolve's prototype. Its reprojection reads the motion target, which draws
	// nothing in a still scene, so this case loads the resolve's own file alone.
	taa: ({ post }) => post.set({ taa: true }),
	fog_volume: ({ scene }) =>
		scene.setFog({ color: '#8090a0', density: 0.05, heightFalloff: 0.2, volumetric: true }),
	// Two effects that each read their own pixel: the engine joins them into one pass and builds that
	// pass's shader from their pieces, so the page loads the effects' host and the final pass's.
	effect_groups: ({ post }) => {
		post.addEffect({ wgsl: TINT, uniforms: { color: [1, 0.9, 0.8] } });
		post.addEffect({ wgsl: TINT, uniforms: { color: [0.9, 0.95, 1] } });
	},
	views: ({ scene, render, textures, geometry, materials }) => {
		const top = scene.createOrthographicCamera({
			height: 6,
			near: 1,
			far: 20,
			position: [0, 10, 0],
		});
		top.setRotationEuler(-Math.PI / 2, 0, 0);
		const pass = render.addPass({ kind: 'scene', camera: top, writes: 'map', size: [64, 64] });
		scene.createMesh({
			mesh: geometry.plane({ width: 1.5, height: 1.5 }),
			material: materials.unlit({ map: textures.fromPass(pass) }),
			position: [0, 1, 0],
		});
	},
	area_lights: ({ scene }) => {
		scene.createRectAreaLight({
			width: 2,
			height: 1,
			range: 6,
			color: '#ffd29a',
			position: [0, 2, 1],
		});
	},
	cutout: (context) => {
		context.quality.set({ contactShadowSteps: 0 });
		context.scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], castShadows: true });
		card(context, { alphaMode: 'mask', alphaCutoff: 0.5, alphaToCoverage: false }, true);
	},
	coverage: (context) =>
		card(context, { alphaMode: 'mask', alphaCutoff: 0.5, alphaToCoverage: true }),
	bump: (context) => {
		const { scene, geometry, materials } = context;
		scene.createMesh({
			mesh: geometry.plane({ width: 1.5, height: 1.5, widthSegments: 16, heightSegments: 16 }),
			material: materials.standard({
				color: '#b8b0a8',
				bumpMap: waves(context),
				bumpScale: 1,
			}),
			position: [0, 1, 0],
		});
	},
	displacement: (context) => displaced(context, false),
	parallax: (context) => displaced(context, true),
	hash: (context) => card(context, { alphaMode: 'hash' }),
	// A crown of three leaf cards: the engine thins them by distance and grows the ones that stay,
	// from the record that a card mesh keeps. The mask cuts each card's round shape.
	cards: (context) => {
		const { scene, geometry, materials } = context;
		const side = 0.55;
		const positions: number[] = [];
		const normals: number[] = [];
		const uvs: number[] = [];
		const indices: number[] = [];
		for (let k = 0; k < 3; k++) {
			const start = k * 4;
			for (const [i, j] of [
				[-0.5, -0.5],
				[0.5, -0.5],
				[0.5, 0.5],
				[-0.5, 0.5],
			] as const) {
				positions.push((k - 1) * 0.7 + i * side, 1 + j * side, 0);
				normals.push(0, 0, 1);
				uvs.push(i + 0.5, j + 0.5);
			}
			indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
		}
		scene.createMesh({
			mesh: geometry.fromArrays({ positions, normals, uvs, indices, levels: { cards: true } }),
			material: materials.standard({
				map: roundCard(context),
				alphaMode: 'mask',
				alphaCutoff: 0.5,
				alphaToCoverage: false,
			}),
		});
	},
	sky: ({ scene }) => scene.setBackground({ sky: { sunPosition: [0, 0.2, -1] } }),
	physical_sky: ({ scene }) => scene.setBackground({ atmosphere: { sunPosition: [0, 0.2, -1] } }),
	// A night sky with a map of one star, which the physical sky draws with a shader of its own.
	star_map: async ({ assets, scene }) => {
		const starMap = await assets.starMapFromData([60, 30, 1, 6500]);
		scene.setBackground({ atmosphere: { sunPosition: [0, -1, 0], starMap } });
	},
	skinning: skinnedCharacter,
	morph: morphedCard,
	texcoords: ({ scene, geometry, materials }) => {
		scene.createMesh({
			mesh: geometry.box(),
			material: texCoordsMaterial(materials),
			position: [0, 1, 0],
		});
	},
	// The page's ?instances=index switch draws the batch's bucket with index-only instance data.
	instance_index: ({ scene, geometry, materials }) => {
		const batch = scene.createInstances(geometry.box(), 4, {
			material: materials.standard({ color: '#c0a080' }),
		});
		for (let k = 0; k < 4; k++) batch.positions.set([k - 1.5, 0.5, 0], k * 3);
		batch.markDirty();
	},
	row_values: ({ scene, geometry, materials }) => {
		const batch = scene.createInstances(geometry.box(), 4, {
			material: materials.standard({ color: '#ffffff' }),
			colors: true,
		});
		for (let k = 0; k < 4; k++) {
			batch.positions.set([k - 1.5, 0.5, 0], k * 3);
			batch.colors?.set([k / 3, 0.5, 1 - k / 3, 1], k * 4);
		}
		batch.markDirty();
	},
	lod_fade: fadingLevels,
	// A tree of cluster patches comes only from the asset tool, so the case loads the model that
	// the tool cut. A frame draws the tree only while its mesh is culled into a layout, which the
	// camera does from outside the ground. WebGL2 picks the patches on the job workers, so it
	// builds no cluster pass and downloads no cluster shader.
	cluster_levels: async ({ scene, assets }) => {
		scene.instantiate(await assets.loadGltf('assets/models/cluster-terrain.glb'));
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 50,
				near: 0.5,
				far: 200,
				position: [0, 12, 34],
				target: [0, 0, 0],
			}),
		);
	},
	// A pick draws the scene into the pass's id target, whose builds load with its first call. The
	// call needs a frame that the camera has drawn, so the case asks on the frame after the first
	// one: a pick during setup has none and answers with a ray, which loads no shader. The live
	// first-use page hears the outcome, and a later update throws the error the runner reports.
	picking: ({ scene, page, time }) => {
		let picked = false;
		let failure: unknown = null;
		return {
			onUpdate() {
				if (failure !== null) {
					const error = failure;
					failure = null;
					throw error;
				}
				if (picked || time.frame < 2) return;
				picked = true;
				void scene.pick(160, 90).then(
					() => page.post('picked', {}),
					(error: unknown) => {
						failure = error;
						page.post('picked', {
							error: error instanceof Error ? error.message : String(error),
						});
					},
				);
			},
		};
	},
	// The volumetric cloud tier draws over the sky, which ?cloudSteps=32 turns on for every GPU
	// path: compatibility mode's preset stops at Medium, which draws the flat layer.
	clouds: ({ scene }) => {
		scene.setBackground({ sky: { cloudCoverage: 0.5, cloudDensity: 0.5, time: 4 } });
	},
	// The physical sky's layered clouds load their shader on first use when the sky sets `clouds`
	// and the preset marches them, which the page's switch keeps above Medium on every path.
	cloud_layers: ({ scene }) => {
		scene.setBackground({
			atmosphere: {
				clouds: {
					layers: [
						{ kind: 'cumulus', coverage: 0.5 },
						{ kind: 'cirrus', coverage: 0.4 },
					],
				},
			},
		});
	},
	// Clouds that cast shadows and draw nowhere, so the page loads no sky's file.
	cloud_shadow: ({ scene }) => {
		scene.createDirectionalLight({ direction: [-0.4, -1, -0.3] });
		scene.setCloudShadows({ clouds: { layers: [{ kind: 'cumulus', coverage: 0.5 }] } });
	},
	// A particle system joined into one strip: the strip's builds load with the plain particle
	// buffer, and no lit build, map or lamp.
	joined_particles: async (context) => {
		const strip = await createParticles(context, {
			position: [0, 1, 0],
			joined: true,
			rate: 30,
			lifetime: 1,
			speed: 0.2,
			size: [0.2, 0.2],
			colors: '#8fd0ff',
			seed: 1,
		});
		return {
			onLateUpdate() {
				strip.update();
			},
		};
	},
	// A particle system lit by the scene: the lit builds load with the plain particle buffer, and no
	// strip, map or lamp.
	lit_particles: async (context) => {
		const smoke = await createParticles(context, {
			position: [0, 1, 0],
			lit: true,
			rate: 30,
			lifetime: 1,
			speed: 0.2,
			size: [0.2, 0.2],
			colors: '#c8d4e0',
			seed: 2,
		});
		return {
			onLateUpdate() {
				smoke.update();
			},
		};
	},
	// A caster whose material lets a color through draws the tinted shadows' own builds, in the sun's
	// shadow pass. Its sun sets no soft edges and no contact shadows, so only those builds load.
	shadow_tint: ({ scene, geometry, materials, quality }) => {
		quality.set({ contactShadowSteps: 0 });
		scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], castShadows: true });
		scene.createMesh({
			mesh: geometry.box({ width: 0.5, height: 1, depth: 0.5 }),
			material: materials.standard({ color: '#808890', shadowTransmission: [0.9, 0.3, 0.2] }),
			position: [0, 0.5, 0],
			castShadows: true,
		});
	},
	// A sun with an angular size draws soft shadow edges, whose search reads the highest casters.
	sun_reach: ({ scene, geometry, materials, quality }) => {
		quality.set({ contactShadowSteps: 0 });
		scene.createDirectionalLight({
			direction: [-0.4, -1, -0.3],
			castShadows: true,
			shadow: { angularSize: 0.0093 },
		});
		scene.createMesh({
			mesh: geometry.box({ width: 0.5, height: 1, depth: 0.5 }),
			material: materials.standard({ color: '#808890' }),
			position: [0, 0.5, 0],
			castShadows: true,
		});
	},
	// The page's ?occlusion=on switch runs GPU occlusion culling, which a marked occluder starts.
	occlusion: ({ scene, geometry, materials }) => {
		scene.createMesh({
			mesh: geometry.box({ width: 4, height: 2, depth: 0.2 }),
			material: materials.standard({ color: '#808890' }),
			position: [0, 1, 1],
			occluder: true,
		});
	},
	overlays: ({ scene, geometry, materials }) => {
		scene.createOverlay({ layers: 1 << 8 });
		scene.createMesh({
			mesh: geometry.plane({ width: 80, height: 40 }),
			material: materials.unlit({ color: '#ffcc40' }),
			position: [60, -40, 0],
			layers: 1 << 8,
		});
	},
	// The camera's one-sample layer takes a blended surface that asks for it, which the High preset
	// draws with several samples. The draw adapter sets `singleLayer` for an add-on feature at the
	// `'resolve'` frame point; no page or add-on declares such a feature today, so this case is the
	// only place that draws the layer's steps.
	single_layer: ({ scene, geometry, materials }) => {
		scene.createMesh({
			mesh: geometry.plane({ width: 1.5, height: 1.5 }),
			material: materials.shader({
				wgsl: PLAIN,
				color: '#7fb0d0',
				opacity: 0.5,
				alphaMode: 'blend',
				singleLayer: true,
			} as ShaderOptions<typeof PLAIN>),
			position: [0, 1, 0],
		});
	},
};

/** The standard material's surface, unchanged, for the one-sample layer's blended pane. */
const PLAIN = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    return defaultSurface(input);
}
`;

/** A custom effect that tints each pixel toward a color. */
const TINT = /* wgsl */ `
struct Uniforms { color: vec3f }

fn effect(input: EffectInput) -> vec4f {
    return vec4f(input.color.rgb * uniforms.color, input.color.a);
}
`;

export default defineSketch(async (context) => {
	const { scene, geometry, materials, quality } = context;
	const use = CASES[feature];
	if (!use)
		throw new Error(
			`the first-use sketch has no case for '${feature}': add one that uses that feature alone`,
		);
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#8fa3b8');
	scene.createHemisphereLight({ skyColor: '#a8c4ff', groundColor: '#5a4a3a', intensity: 1 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 2, 5], target: [0, 0.8, 0] }),
	);
	const ground = scene.createMesh({
		mesh: geometry.plane({ width: 6, height: 6 }),
		material: materials.standard({ color: '#9a948a', roughness: 0.85 }),
		receiveShadows: true,
	});
	ground.setRotationEuler(-Math.PI / 2, 0, 0);
	return (await use(context)) ?? {};
});
