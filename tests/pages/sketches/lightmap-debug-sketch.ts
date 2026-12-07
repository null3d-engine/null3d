// The light-map debug views and switches on one quad that fills the canvas: a light map of 40 x 30
// texels, 20 x 20 pixels each at 800 x 600, whose radiance holds a block of exact zero texels in a
// ring of texels one step above zero, and a uniform patch; and whose direction holds a block of
// zero texels and a patch that points along x. A normal map of ridges makes the direction weight
// the lit picture. The light map alone lights the quad, so a light-map switch moves the whole lit
// frame. The metal takes the built-in room as the scene's environment, which no other material
// draws with. The page names the material, the view and the switches by message, and the sketch
// answers each with 'settled' once the scene's pipelines are built. The light map loads
// without padding, so the zero texels stay zero. The page builds nothing else, so the test keeps no
// reference image.
import { defineSketch, type Material } from '@null3d/engine';
import { lightMapUrl } from '../lib/light-map-files';
import { LIGHT_MAP } from '../lib/lightmap-debug-layout';

const { width, height, zero, ring, patch, zeroDirection, xDirection } = LIGHT_MAP;

/** True when texel `x`, `y` lies in the box `box`, whose ends are exclusive. */
const inside = (box: { x: number; y: number; w: number; h: number }, x: number, y: number) =>
	x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;

/**
 * The radiance's sRGB bytes: a warm gray that varies across the map, the zero block, the ring of
 * texels one step above zero around it, and the uniform patch.
 */
function radianceBytes(): Uint8Array {
	const bytes = new Uint8Array(width * height * 3);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 3;
			let texel: readonly number[];
			if (inside(zero, x, y)) texel = [0, 0, 0];
			else if (inside(ring, x, y)) texel = ring.texel;
			else if (inside(patch, x, y)) texel = patch.texel;
			else {
				const glow = 0.55 + 0.2 * Math.sin((x / width) * Math.PI * 2 + y / height);
				texel = [(0.9 * glow + 0.1) * 255, (0.8 * glow + 0.1) * 255, (0.6 * glow + 0.1) * 255];
			}
			for (let c = 0; c < 3; c++) bytes[at + c] = Math.round(texel[c] as number);
		}
	return bytes;
}

/**
 * The direction per direction texel, as three signed bytes of 127: zero in its block, along x in
 * its patch, and elsewhere a direction that turns across the map, so a ridge's slopes face toward
 * it and away from it.
 */
function directionBytes(): Uint8Array {
	const sideX = width / 2;
	const sideY = height / 2;
	const bytes = new Uint8Array(sideX * sideY * 3);
	for (let y = 0; y < sideY; y++)
		for (let x = 0; x < sideX; x++) {
			let d: readonly number[];
			if (inside(zeroDirection, x, y)) d = [0, 0, 0];
			else if (inside(xDirection, x, y)) d = [1, 0, 0];
			else {
				const across = (x / (sideX - 1)) * 2 - 1;
				const down = (y / (sideY - 1)) * 2 - 1;
				d = unit(across * 0.9, down * 0.35, 0.55);
			}
			const at = (y * sideX + x) * 3;
			for (let c = 0; c < 3; c++) bytes[at + c] = Math.round((d[c] as number) * 127) & 0xff;
		}
	return bytes;
}

/** `x`, `y` and `z` scaled to unit length. */
function unit(x: number, y: number, z: number): [number, number, number] {
	const length = Math.sqrt(x * x + y * y + z * z) || 1;
	return [x / length, y / length, z / length];
}

/** A normal map of ridges along x, as four bytes per texel: the normal mapped from -1 to 1. */
function normalBytes(): Uint8Array {
	const bytes = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [nx, ny, nz] = unit(Math.cos((x / width) * Math.PI * 8) * 0.9, 0, 1);
			const at = (y * width + x) * 4;
			bytes[at] = Math.round((nx * 0.5 + 0.5) * 255);
			bytes[at + 1] = Math.round((ny * 0.5 + 0.5) * 255);
			bytes[at + 2] = Math.round((nz * 0.5 + 0.5) * 255);
			bytes[at + 3] = 255;
		}
	return bytes;
}

/**
 * A quad that fills the orthographic view of a 4:3 canvas, whose first texture coordinates run
 * from the top left, so the light map's first row lies along the canvas's top edge.
 */
function quad() {
	const x = 4 / 3;
	const positions = new Float32Array([-x, 1, 0, x, 1, 0, -x, -1, 0, x, -1, 0]);
	const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
	const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
	const indices = new Uint16Array([0, 2, 3, 0, 3, 1]);
	return { positions, normals, uvs, indices };
}

export default defineSketch(
	async ({ scene, materials, geometry, textures, assets, quality, page, debug }) => {
		quality.set({ governor: false });
		scene.setBackground('#000000');
		scene.setActiveCamera(
			scene.createOrthographicCamera({
				height: 2,
				near: 0.1,
				far: 20,
				position: [0, 0, 5],
				target: [0, 0, 0],
			}),
		);
		const room = await assets.builtinEnvironment('room');

		const file = lightMapUrl({
			width,
			height,
			radiance: radianceBytes(),
			direction: directionBytes(),
		});
		const [map, secondSet] = await Promise.all([
			assets.loadLightMap(file, { padding: 0 }),
			assets.loadLightMap(file, { padding: 0, uvSet: 1 }),
		]);
		const normalMap = textures.fromData({
			width,
			height,
			colorSpace: 'linear',
			data: normalBytes(),
		});
		const base = {
			color: '#ffffff',
			roughness: 1,
			metalness: 0,
			lightMapIntensity: LIGHT_MAP.intensity,
			normalMap,
		};
		const look = { ...base, lightMap: map.texture, lightMapDirection: map.directionTexture };
		const mapped = () => materials.standard(look);
		const byName: Record<string, () => Material> = {
			// The light-mapped quad, made again on each message, so a switch must reach a new material.
			mapped,
			// A material without a light map.
			plain: () => materials.standard({ color: '#ffffff', roughness: 1 }),
			// A light map on the second set, which the quad lacks, so the quad falls back to its first.
			fellBack: () => materials.standard({ ...base, lightMap: secondSet.texture }),
			// A metal that takes a share of the environment's light below 1.
			metal: () => materials.standard({ ...look, metalness: 1, roughness: 0.4, envIntensity: 0.3 }),
		};
		const mesh = scene.createMesh({ mesh: geometry.fromArrays(quad()), material: mapped() });

		// Each message names a material as 'material:<name>', a view as 'view:<name>', or a switch as
		// 'lightMaps:on|off', 'lightMapDirections:on|off' or 'metalEnvironment:<mode>'.
		page.onMessage((message) => {
			if (typeof message !== 'string') return;
			const [what = '', value = ''] = message.split(':');
			if (what === 'material') {
				const make = byName[value];
				if (!make) throw new Error(`the sketch has no material '${value}'`);
				mesh.setMaterial(make());
				scene.setEnvironment(value === 'metal' ? room : null);
			} else if (what === 'view') debug.view(value);
			else if (what === 'lightMaps') debug.lightMaps(value === 'on');
			else if (what === 'lightMapDirections') debug.lightMapDirections(value === 'on');
			else if (what === 'metalEnvironment')
				debug.metalEnvironment(value as 'material' | 'off' | 'on');
			else throw new Error(`the sketch reads no message '${message}'`);
			void scene.warmUp().then(() => page.post('settled'));
		});
		page.post('ready');
	},
);
