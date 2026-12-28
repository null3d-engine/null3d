// Wetness on standard materials: rain darkens porous surfaces and lowers roughness, porosity
// controls how much, and a water level soaks the wall below it and damps a band above it. Seven
// columns of one wall share a checker map: dry, uniform wet with the surface's own porosity and
// with 0 and 1, a waterline, and the material that the weather add-on drives beside the same
// values set by hand. The page turns the ambient light off and the sun on to read the gloss.
import { defineSketch, type Texture } from '@null3d/engine';
import { createWetSurface } from '../../../examples/addons/weather/index';

/** The world places of the seven columns. */
export const COLUMNS = [-2.73, -1.82, -0.91, 0, 0.91, 1.82, 2.73] as const;
/** The camera's world height and the height of the view, whose centre it sits at. */
export const CAMERA_Y = 1;
export const VIEW_HEIGHT = 4;
/** The waterline's world height, its band, and the samples that the test reads. */
export const WATER_LEVEL = 0;
export const WATER_BAND = 1.5;
export const TEXTURE_Y = 1.95;
export const TEXTURE_DX = 0.17;
export const BELOW_Y = -0.5;
export const DAMP_Y = 0.5;
export const FAR_Y = 2.6;
/** The checker's texels: bottom row then top row, sRGB. */
const CHECKER = [
	0x50, 0x50, 0x50, 0xff, 0xe0, 0xe0, 0xe0, 0xff, 0xe0, 0xe0, 0xe0, 0xff, 0x50, 0x50, 0x50, 0xff,
];

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures, page, post } = ctx;
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	const camera = scene.createOrthographicCamera({
		height: VIEW_HEIGHT,
		near: 0.1,
		far: 20,
		position: [0, CAMERA_Y, 6],
		target: [0, CAMERA_Y, 0],
	});
	scene.setActiveCamera(camera);
	const sun = scene.createDirectionalLight({
		direction: [0, 0, -1],
		color: '#ffffff',
		intensity: 0,
	});
	const ambient = scene.createAmbientLight({ color: '#ffffff', intensity: 1 });
	const map: Texture = textures.fromData({
		width: 2,
		height: 2,
		data: new Uint8Array(CHECKER),
		colorSpace: 'srgb',
		wrap: 'clamp',
	});
	const look = { color: '#b0b0b0', roughness: 0.8, metalness: 0, map };
	const wet = createWetSurface(ctx);
	const weatherDriven = materials.standard(look);
	wet.apply(weatherDriven, { waterLevel: WATER_LEVEL, band: WATER_BAND });
	const panels = [
		materials.standard(look),
		materials.standard({ ...look, wetness: { amount: 1 } }),
		materials.standard({ ...look, wetness: { amount: 1, porosity: 0 } }),
		materials.standard({ ...look, wetness: { amount: 1, porosity: 1 } }),
		materials.standard({
			...look,
			wetness: { waterLevel: WATER_LEVEL, band: WATER_BAND },
		}),
		materials.standard({
			...look,
			wetness: {
				amount: 1,
				porosity: 0.5,
				roughness: 0.16,
				waterLevel: WATER_LEVEL,
				band: WATER_BAND,
			},
		}),
		weatherDriven,
	];
	const plane = geometry.plane({ width: 0.68, height: 3.8 });
	for (let k = 0; k < COLUMNS.length; k++)
		scene.createMesh({
			mesh: plane,
			material: panels[k] as (typeof panels)[number],
			position: [COLUMNS[k] as number, CAMERA_Y, 0],
		});
	page.onMessage((name) => {
		if (name !== 'specular') return;
		ambient.setIntensity(0);
		sun.setIntensity(3);
		page.post('specular');
	});
	return {};
});
