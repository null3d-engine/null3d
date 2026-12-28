// A pane that casts a shadow on a gray floor under the sun or a lamp: `pane` names what it is
// (`opaque`, `tint`, `cloth`, `attenuate` or `none`), `tint` picks the shadow transmission color
// (`red`, `green`, `blue` or `black`), and `light` names the light (`sun`, `spot` or `point`). The
// spec reads the floor under the shadow and a point of open floor, and compares their linear colors.
import { defineSketch, type Material } from '@null3d/engine';
import {
	AMBIENT,
	ATTENUATION_COLOR,
	ATTENUATION_DISTANCE,
	CAMERA,
	EXTRA_PANE_CENTER,
	FLOOR_COLOR,
	LAMP_INTENSITY,
	LAMP_POSITION,
	LAMP_TARGET,
	PANE_CENTER,
	PANE_SIZE,
	SUN_DIRECTION,
	SUN_INTENSITY,
	THICKNESS,
	TINTS,
	type Vec3,
} from '../lib/colored-shadow-scene.ts';

const params = new URL(import.meta.url).searchParams;
const pane = params.get('pane') ?? 'opaque';
const tint = params.get('tint') ?? 'red';
const light = params.get('light') ?? 'sun';
const extra = params.get('extra');
const thickness = Number(params.get('thickness') ?? THICKNESS);

/** The linear color of the pane's `tint` switch, or black for `black`. */
function tintColor(): Vec3 {
	if (tint === 'black') return [0, 0, 0];
	return TINTS[tint as keyof typeof TINTS] ?? TINTS.red;
}

export default defineSketch(({ scene, geometry, materials, textures, post, quality }) => {
	quality.set({ governor: false, shadowFilter: 3, farCascadeInterval: 1 });
	post.set({ toneMapping: 'none', ao: false });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: CAMERA.fov,
			position: [...CAMERA.position],
			target: [...CAMERA.target],
			near: 0.5,
			far: 60,
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: AMBIENT });
	if (light === 'sun') {
		scene.createDirectionalLight({
			direction: [...SUN_DIRECTION],
			color: '#ffffff',
			intensity: SUN_INTENSITY,
			castShadows: true,
			shadow: { distance: 40 },
		});
	} else if (light === 'spot') {
		scene.createSpotLight({
			position: [...LAMP_POSITION],
			target: [...LAMP_TARGET],
			color: '#ffffff',
			intensity: LAMP_INTENSITY,
			range: 40,
			angle: 0.5,
			penumbra: 0,
			castShadows: true,
		});
	} else {
		scene.createPointLight({
			position: [...LAMP_POSITION],
			color: '#ffffff',
			intensity: LAMP_INTENSITY,
			range: 40,
			castShadows: true,
		});
	}
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({
			color: [...FLOOR_COLOR],
			roughness: 1,
			metalness: 0,
			specularIntensity: 0,
		}),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	// The panes only cast: they show nothing and hide nothing, so the camera sees the floor's
	// shadow where it lands, not the pane in front of it.
	const common = {
		color: [0.4, 0.4, 0.4] as const,
		roughness: 1,
		metalness: 0,
		specularIntensity: 0,
		colorWrite: false,
		depthWrite: false,
		shadowSide: 'both' as const,
	};
	if (extra === 'opaque')
		scene.createMesh({
			mesh: geometry.box({
				width: PANE_SIZE[0],
				height: PANE_SIZE[1],
				depth: PANE_SIZE[2],
			}),
			material: materials.standard(common),
			position: [...EXTRA_PANE_CENTER],
			castShadows: true,
		});
	if (pane === 'none') return;
	let material: Material;
	if (pane === 'opaque') material = materials.standard(common);
	else if (pane === 'tint' || pane === 'black')
		material = materials.standard({ ...common, shadowTransmission: tintColor() });
	else if (pane === 'cloth')
		material = materials.standard({
			...common,
			doubleSided: true,
			diffuseTransmission: 0.6,
			diffuseTransmissionColor: [0.9, 0.8, 0.5],
			shadowTransmission: TINTS.cloth,
		});
	else if (pane === 'masked')
		material = materials.standard({
			...common,
			map: textures.fromData({
				width: 2,
				height: 2,
				data: new Uint8Array(16).fill(255),
				wrap: 'repeat',
				mipmaps: false,
			}),
			alphaMode: 'mask',
			alphaCutoff: 0.5,
			shadowTransmission: tintColor(),
		});
	else if (pane === 'attenuate')
		material = materials.standard({
			...common,
			shadowTransmission: [1, 1, 1],
			attenuationColor: [...ATTENUATION_COLOR],
			attenuationDistance: ATTENUATION_DISTANCE,
			thickness,
		});
	else throw new Error(`unknown pane ${pane}`);
	scene.createMesh({
		mesh: geometry.box({
			width: PANE_SIZE[0],
			height: PANE_SIZE[1],
			depth: PANE_SIZE[2],
		}),
		material,
		position: [...PANE_CENTER],
		castShadows: true,
	});
});
