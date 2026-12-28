// Wetness on standard materials: rain darkens porous surfaces and lowers roughness, porosity
// controls how much, and a water level soaks the wall below it and damps a band above it. Eleven
// columns of one wall: seven share a checker map, with dry, uniform wet at the surface's own
// porosity and at 0 and 1, a waterline, and the material that the weather add-on drives beside the
// same values set by hand; a custom surface pair replaces its base color after defaultSurface; and
// a smooth pair with a normal map reads the gloss. The page turns the ambient light off and the sun
// on to read the gloss.
import { defineSketch, type Texture } from '@null3d/engine';
import { createWetSurface } from '../../../examples/addons/weather/index';

/** The world places of the eleven columns. */
export const COLUMNS = [-3.2, -2.56, -1.92, -1.28, -0.64, 0, 0.64, 1.28, 1.92, 2.56, 3.2] as const;
/** The camera's world height and the height of the view, whose centre it sits at. */
export const CAMERA_Y = 1;
export const VIEW_HEIGHT = 4;
/** The waterline's world height, its band, and the samples that the test reads. */
export const WATER_LEVEL = 0;
export const WATER_BAND = 1.5;
export const TEXTURE_Y = 1.95;
export const TEXTURE_DX = 0.125;
export const BELOW_Y = -0.5;
export const DAMP_Y = 0.5;
export const FAR_Y = 2.6;
/** The checker's texels: bottom row then top row, sRGB. */
const CHECKER = [
	0x50, 0x50, 0x50, 0xff, 0xe0, 0xe0, 0xe0, 0xff, 0xe0, 0xe0, 0xe0, 0xff, 0x50, 0x50, 0x50, 0xff,
];
/** Two tangent-space normals: straight out, and tilted up by 30 degrees, in linear color. */
const NORMALS = new Uint8Array([
	128, 128, 255, 255, 128, 192, 239, 255, 128, 128, 255, 255, 128, 192, 239, 255,
]);
/** A custom surface that replaces its base color after defaultSurface, to prove wetness runs after it. */
const CUSTOM_SURFACE = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.8);
    return s;
}
`;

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
	const normalMap: Texture = textures.fromData({
		width: 2,
		height: 2,
		data: NORMALS,
		colorSpace: 'linear',
		wrap: 'clamp',
	});
	const look = { color: '#b0b0b0', roughness: 0.8, metalness: 0, map };
	const wet = createWetSurface(ctx);
	const weatherDriven = materials.standard(look);
	wet.apply(weatherDriven, { waterLevel: WATER_LEVEL, band: WATER_BAND });
	const custom = { wgsl: CUSTOM_SURFACE, roughness: 0.8, metalness: 0 };
	const smooth = { color: '#b0b0b0', roughness: 0.05, metalness: 0, normalMap };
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
		materials.shader(custom),
		materials.shader({ ...custom, wetness: { amount: 1 } }),
		materials.standard(smooth),
		materials.standard({ ...smooth, wetness: { amount: 1, porosity: 0 } }),
	];
	const plane = geometry.plane({ width: 0.5, height: 3.8 });
	for (let k = 0; k < COLUMNS.length; k++)
		scene.createMesh({
			mesh: plane,
			material: panels[k] as (typeof panels)[number],
			position: [COLUMNS[k] as number, CAMERA_Y, 0],
		});
	page.onMessage((name) => {
		if (name !== 'specular') return;
		ambient.setIntensity(0);
		sun.setIntensity(0.5);
		page.post('specular');
	});
	return {};
});
