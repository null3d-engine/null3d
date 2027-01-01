// A pane that casts a shadow on a gray floor under the sun: ?pane= names what it is: `opaque`, `red`
// glass, a `volume` twice as thick as the distance over which it takes its color, or `none`. The
// spec compares the floor's linear light under the shadow between them.
import { defineSketch, type StandardOptions } from '@null3d/engine';
import {
	AMBIENT,
	ATTENUATION_COLOR,
	ATTENUATION_DISTANCE,
	CAMERA,
	FLOOR_COLOR,
	PANE_CENTER,
	PANE_SIZE,
	RED,
	SUN_DIRECTION,
	SUN_INTENSITY,
	THICKNESS,
} from '../lib/colored-shadow-scene.ts';

const PANES: Record<string, StandardOptions | undefined> = {
	none: undefined,
	opaque: {},
	red: { shadowTransmission: RED },
	volume: {
		shadowTransmission: [1, 1, 1],
		attenuationColor: ATTENUATION_COLOR,
		attenuationDistance: ATTENUATION_DISTANCE,
		thickness: THICKNESS,
	},
};

const name = new URL(import.meta.url).searchParams.get('pane') ?? 'opaque';
if (!(name in PANES)) throw new Error(`unknown pane ${name}`);

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	quality.set({ governor: false, shadowFilter: 3, farCascadeInterval: 1 });
	post.set({ toneMapping: 'none', ao: false });
	scene.setBackground('#000000');
	scene.setActiveCamera(scene.createPerspectiveCamera({ ...CAMERA, near: 0.5, far: 60 }));
	scene.createAmbientLight({ color: '#ffffff', intensity: AMBIENT });
	scene.createDirectionalLight({
		direction: SUN_DIRECTION,
		color: '#ffffff',
		intensity: SUN_INTENSITY,
		castShadows: true,
		shadow: { distance: 40 },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({ color: FLOOR_COLOR, roughness: 1, specularIntensity: 0 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const pane = PANES[name];
	if (!pane) return;
	// The pane only casts: it shows nothing and hides nothing, so the camera sees the floor's shadow
	// where it lands, not the pane in front of it.
	scene.createMesh({
		mesh: geometry.box({ width: PANE_SIZE[0], height: PANE_SIZE[1], depth: PANE_SIZE[2] }),
		material: materials.standard({
			colorWrite: false,
			depthWrite: false,
			shadowSide: 'both',
			...pane,
		}),
		position: PANE_CENTER,
		castShadows: true,
	});
});
