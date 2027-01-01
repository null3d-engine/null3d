// The tinted shadow of each kind of caster, on a white floor that the camera sees from above. The
// casters show nothing, so the picture holds their shadows alone. The far row, from the left: red
// glass, a pane whose mask cuts holes, thin cloth, a volume twice as thick as its color's distance,
// and an opaque pane, whose shadow stays gray. The near row: two instances, a custom material whose
// vertices sway, a pane that a displacement map bends, a skinned column, and a black pane, whose
// shadow is gray too.
// ?light=lamps puts a point light and a spot light of a wide disc in the sun's place. ?soft gives
// the sun an angular size, and clouds that shade the floor and the tinted light alike. ?far looks
// from far away, where a far cascade holds the shadows, and names the red glass as the sun's hero.
// ?casters=plain drops the mask, cloth, custom, displacement and skinned casters, leaving the
// standard panes and their instances, for a software GPU's lighter run.
import { defineSketch, type MeshGeometry, type StandardOptions } from '@null3d/engine';
import { animateObject, createAnimationRig, skinObject } from '@null3d/engine/internal';
import {
	CHAIN,
	CLIP,
	characterMesh,
	KEY_TIMES,
	rotationKeys,
} from '../../../bench/scenes/skinning';

const params = new URL(import.meta.url).searchParams;
const LAMPS = params.get('light') === 'lamps';
const SOFT = params.has('soft');
const FAR = params.has('far');
const PLAIN = params.get('casters') === 'plain';

/** Linear colors that the casters let through. */
const RED = [0.8, 0.1, 0.05] as const;
const GREEN = [0.1, 0.7, 0.15] as const;
const BLUE = [0.1, 0.25, 0.85] as const;
const CLOTH = [0.9, 0.55, 0.15] as const;

/** Sways each vertex along x with its height across the pane. */
const SWAY = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    return vec3f(0.35 * sin(input.position.y * 4.0), 0.0, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    return defaultSurface(input);
}
`;

export default defineSketch(({ scene, geometry, materials, textures, post, quality }) => {
	quality.set({ governor: false, shadowFilter: 3, farCascadeInterval: 1, bounceRays: 0 });
	post.set({ toneMapping: 'none', ao: false });
	scene.setBackground('#000000');
	// From far away the camera holds the same floor in a narrower view.
	const height = FAR ? 60 : 12;
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: (2 * Math.atan(3.4 / height) * 180) / Math.PI,
			position: [0, height, 0.01],
			target: [0, 0, 0],
			near: 1,
			far: 200,
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.4 });

	/** What every caster shares: it writes neither color nor depth, so it only casts. */
	const unseen = { colorWrite: false, depthWrite: false, shadowSide: 'both' } as const;
	const pane = geometry.box({ width: 1.5, height: 0.06, depth: 1.5 });
	const place = (column: number, row: number): [number, number, number] => [
		(column - 2) * 2.2,
		1.6,
		row === 0 ? -1.4 : 1.6,
	];
	const add = (column: number, row: number, options: StandardOptions, mesh: MeshGeometry = pane) =>
		scene.createMesh({
			mesh,
			material: materials.standard({ ...unseen, ...options }),
			position: place(column, row),
			castShadows: true,
		});

	const glass = add(0, 0, { shadowTransmission: RED });
	/** The turn that lays an upright plane on its back. */
	const rotation: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
	// The plain scene keeps the standard panes and their instances. The five casters here each
	// draw a template of their own, and on SwiftShader each adds a large shader build.
	if (!PLAIN) {
		const holes = textures.fromData({
			width: 4,
			height: 4,
			data: Uint8Array.from({ length: 64 }, (_, k) =>
				k % 4 === 3 && ((k >> 2) + (k >> 4)) % 2 === 0 ? 0 : 255,
			),
			filter: 'nearest',
			mipmaps: false,
		});
		add(1, 0, { map: holes, alphaMode: 'mask', alphaCutoff: 0.5, shadowTransmission: GREEN });
		add(2, 0, {
			doubleSided: true,
			diffuseTransmission: 0.6,
			diffuseTransmissionColor: CLOTH,
			shadowTransmission: CLOTH,
		});
		const flat = geometry.plane({
			width: 1.4,
			height: 1.4,
			widthSegments: 16,
			heightSegments: 16,
		});
		scene.createMesh({
			mesh: flat,
			material: materials.shader({ ...unseen, wgsl: SWAY, shadowTransmission: RED }),
			position: place(1, 1),
			rotation,
			castShadows: true,
		});
		// A ramp of height along x, which the light's slant shows as a pane that rises.
		const ramp = textures.fromData({
			width: 16,
			height: 1,
			data: Uint8Array.from({ length: 64 }, (_, k) => (k % 4 === 3 ? 255 : (k >> 2) * 17)),
			colorSpace: 'linear',
		});
		const bent = add(
			2,
			1,
			{ displacementMap: ramp, displacementScale: 1, shadowTransmission: GREEN },
			flat,
		);
		bent.setRotation(...rotation);
		const rig = createAnimationRig(scene, {
			joints: CHAIN.map((joint, j) => ({
				name: `joint${j}`,
				parent: joint.parent,
				translation: [...joint.translation],
				rotation: [0, 0, 0, 1],
				scale: [1, 1, 1],
				inverseBind: [...joint.inverseBind],
			})),
			clips: [
				{
					name: CLIP,
					tracks: CHAIN.map((_, j) => ({
						joint: j,
						channel: 'rotation' as const,
						interpolation: 'step' as const,
						times: KEY_TIMES,
						values: rotationKeys(j),
					})),
				},
			],
		});
		const column = add(3, 1, { shadowTransmission: BLUE }, geometry.fromArrays(characterMesh()));
		column.setRotation(...rotation);
		const animator = animateObject(column, rig);
		skinObject(column, animator);
		animator.play(CLIP, { speed: 0 });
	}
	add(3, 0, {
		shadowTransmission: [1, 1, 1],
		attenuationColor: [0.4, 0.6, 0.9],
		attenuationDistance: 1,
		thickness: 2,
	});
	add(4, 0, {});

	const pair = scene.createInstances(geometry.box({ width: 0.6, height: 0.06, depth: 1.5 }), 2, {
		material: materials.standard({ ...unseen, shadowTransmission: BLUE }),
		castShadows: true,
	});
	for (let k = 0; k < 2; k++) {
		const [x, y, z] = place(0, 1);
		pair.positions.set([x + (k - 0.5) * 0.9, y, z], k * 3);
		pair.rotations.set([0, 0, 0, 1], k * 4);
		pair.scales.set([1, 1, 1], k * 3);
	}
	pair.markDirty();
	add(4, 1, { shadowTransmission: '#000000' });

	if (LAMPS) {
		const shared = { color: '#ffffff', range: 40, castShadows: true } as const;
		scene.createPointLight({ ...shared, position: [-3.5, 6, 0], intensity: 60 });
		scene.createSpotLight({
			...shared,
			position: [3.5, 7, 0],
			direction: [0, -1, 0],
			intensity: 90,
			angle: 0.9,
			penumbra: 0.2,
			shadow: { angularSize: 0.1 },
		});
	} else
		scene.createDirectionalLight({
			direction: [0.25, -1, 0.1],
			color: '#ffffff',
			intensity: 2,
			castShadows: true,
			shadow: {
				distance: FAR ? 120 : 40,
				cascades: 3,
				...(SOFT && { angularSize: 0.1 }),
				...(FAR && { hero: glass }),
			},
		});
	if (SOFT) {
		// The smallest clouds are 200 meters wide. At 40 meters for each of the scene's units, the floor
		// in view spans one and a half of them, so an edge of shade crosses it.
		scene.setBackground({ atmosphere: { sunPosition: [-0.25, 1, -0.1], metersPerUnit: 40 } });
		scene.setCloudShadows({
			distance: 60,
			clouds: {
				wind: 0,
				boil: 0,
				growth: 0,
				layers: [
					{ kind: 'cumulus', base: 500, thickness: 200, coverage: 0.5, size: 200, towers: 0 },
				],
			},
		});
	}
	scene.createMesh({
		mesh: geometry.plane({ width: 40, height: 40 }),
		material: materials.standard({ color: [0.6, 0.6, 0.6], roughness: 1, specularIntensity: 0 }),
		rotation,
		receiveShadows: true,
	});
});
