// The light-map debug views and switches on one quad that fills the canvas: a light map of 40 x 30
// texels, 20 x 20 pixels each at 800 x 600, whose radiance holds a block of exact zero texels in a
// ring of texels one step above zero, and a uniform patch; and whose direction holds a block of
// zero texels and a patch that points along x. A normal map of ridges makes the direction weight
// the lit picture. The light map alone lights the quad, so a light-map switch moves the whole lit
// frame. The metal takes the built-in room as the scene's environment, which no other material
// draws with. The light map loads without padding, so the zero texels stay zero.
//
// Three maps of sizes of their own come before the light map in WebGL2's order of shared units,
// so the light map samples a unit past the first few. The same light map also loads as half
// floats, and as two textures of the sketch's own, a radiance and a direction that share an
// array. A material with parallax binds its maps in a group of another shape, a second quad has
// the second texture coordinates, and a texture of RGBM bytes holds the radiance with a scale in
// its alpha. The page names the material, the view and the switches by
// message, and the sketch answers each with 'settled' once the scene's pipelines are built. The
// page builds nothing else, so the test keeps no reference image.
import { defineSketch, type Material, type Textures } from '@null3d/engine';
import { halfRadiance, lightMapUrl } from '../lib/light-map-files';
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
 * The direction at direction texel `x`, `y`, at half the radiance's sides: zero in its block, along
 * x in its patch, and elsewhere a direction that turns across the map, so a ridge's slopes face
 * toward it and away from it.
 */
function directionAt(x: number, y: number): readonly number[] {
	if (inside(zeroDirection, x, y)) return [0, 0, 0];
	if (inside(xDirection, x, y)) return [1, 0, 0];
	const across = (x / (width / 2 - 1)) * 2 - 1;
	const down = (y / (height / 2 - 1)) * 2 - 1;
	return unit(across * 0.9, down * 0.35, 0.55);
}

/** The direction payload: three signed bytes of 127 per direction texel. */
function directionBytes(): Uint8Array {
	const sideX = width / 2;
	const sideY = height / 2;
	const bytes = new Uint8Array(sideX * sideY * 3);
	for (let y = 0; y < sideY; y++)
		for (let x = 0; x < sideX; x++) {
			const d = directionAt(x, y);
			const at = (y * sideX + x) * 3;
			for (let c = 0; c < 3; c++) bytes[at + c] = Math.round((d[c] as number) * 127) & 0xff;
		}
	return bytes;
}

/**
 * The direction as a texture of its own at the radiance's sides, as four bytes per texel that hold
 * 0.5 + 0.5 d, the form that a direction map stores.
 */
function directionMapBytes(): Uint8Array {
	const bytes = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const d = directionAt(x >> 1, y >> 1);
			const at = (y * width + x) * 4;
			for (let c = 0; c < 3; c++) bytes[at + c] = Math.round((0.5 + 0.5 * (d[c] as number)) * 255);
			bytes[at + 3] = 255;
		}
	return bytes;
}

/** The radiance's bytes with a fourth byte of `alpha` per texel, for a texture of the sketch's own. */
function radianceRgba(alpha = 255): Uint8Array {
	const rgb = radianceBytes();
	const bytes = new Uint8Array(width * height * 4).fill(alpha);
	for (let texel = 0; texel < width * height; texel++)
		for (let c = 0; c < 3; c++) bytes[texel * 4 + c] = rgb[texel * 3 + c] as number;
	return bytes;
}

/**
 * The radiance as RGBM bytes: each texel's color under the alpha of the layout, which scales it.
 * The zero block holds a bright color under an alpha of 0, so it is zero only once decoded.
 */
function rgbmBytes(): Uint8Array {
	const bytes = radianceRgba(LIGHT_MAP.rgbmAlpha);
	for (let y = zero.y; y < zero.y + zero.h; y++)
		for (let x = zero.x; x < zero.x + zero.w; x++)
			bytes.set([200, 200, 200, 0], (y * width + x) * 4);
	return bytes;
}

/** A texture of `side` x `side` texels in `colorSpace`, each the four bytes of `texel`. */
function solid(
	textures: Textures,
	side: number,
	texel: readonly number[],
	colorSpace: 'srgb' | 'linear',
) {
	const data = new Uint8Array(side * side * 4);
	for (let at = 0; at < data.length; at++) data[at] = texel[at % 4] as number;
	return textures.fromData({ width: side, height: side, colorSpace, data });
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

		const radiance = radianceBytes();
		const direction = directionBytes();
		const file = lightMapUrl({ width, height, radiance, direction });
		const halfFile = lightMapUrl({
			width,
			height,
			encoding: 'rgba16float',
			radiance: halfRadiance(radiance),
			direction,
		});
		const [map, secondSet, half] = await Promise.all([
			assets.loadLightMap(file, { padding: 0 }),
			assets.loadLightMap(file, { padding: 0, uvSet: 1 }),
			assets.loadLightMap(halfFile, { padding: 0 }),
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
			// White maps that change no value, at sizes of their own, so each takes a unit of its own.
			map: solid(textures, 4, [255, 255, 255, 255], 'srgb'),
			metalnessRoughnessMap: solid(textures, 8, [0, 255, 255, 255], 'linear'),
			aoMap: solid(textures, 16, [255, 255, 255, 255], 'linear'),
		};
		const look = { ...base, lightMap: map.texture, lightMapDirection: map.directionTexture };
		const mapped = () => materials.standard(look);
		const ownTextures = {
			lightMap: textures.fromData({ width, height, colorSpace: 'linear', data: radianceRgba() }),
			lightMapDirection: textures.fromData({
				width,
				height,
				colorSpace: 'linear',
				data: directionMapBytes(),
			}),
		};
		const flat = solid(textures, 2, [0, 0, 0, 255], 'linear');
		const rgbm = textures.fromData({ width, height, colorSpace: 'linear', data: rgbmBytes() });
		const byName: Record<string, () => Material> = {
			// The light-mapped quad, made again on each message, so a switch must reach a new material.
			mapped,
			// A material without a light map.
			plain: () => materials.standard({ color: '#ffffff', roughness: 1 }),
			// A light map on the second set, which the quad lacks, so the quad falls back to its first.
			fellBack: () => materials.standard({ ...base, lightMap: secondSet.texture }),
			// A metal that takes a share of the environment's light below 1.
			metal: () => materials.standard({ ...look, metalness: 1, roughness: 0.4, envIntensity: 0.3 }),
			// The same light map as half floats, with its direction in the texture's second level.
			half: () =>
				materials.standard({
					...base,
					lightMap: half.texture,
					lightMapDirection: half.directionTexture,
				}),
			// A radiance and a direction in textures of the sketch's own, which share an array.
			own: () => materials.standard({ ...base, ...ownTextures }),
			// Parallax over a flat height map, so the maps' group takes the parallax shape.
			parallax: () => materials.standard({ ...look, displacementMap: flat, parallax: true }),
			// The light map on the second set, over the quad that has one.
			secondSet: () => materials.standard({ ...base, lightMap: secondSet.texture }),
			// The radiance as RGBM bytes, which the material decodes.
			rgbm: () => materials.standard({ ...base, lightMap: rgbm, lightMapDecode: 'rgbm' }),
			// The same light map under a least radiance, which the plain view shows in dark texels.
			floor: () =>
				materials.standard({ ...look, lightMapMinRadiance: LIGHT_MAP.lightMapMinRadiance }),
		};
		const shape = quad();
		const mesh = scene.createMesh({ mesh: geometry.fromArrays(shape), material: mapped() });
		const withSecondSet = scene.createMesh({
			mesh: geometry.fromArrays({ ...shape, uvs1: shape.uvs }),
			material: mapped(),
		});
		withSecondSet.setVisible(false);

		// Each message names a material as 'material:<name>', a view as 'view:<name>', or a switch as
		// 'lightMaps:on|off', 'lightMapDirections:on|off' or 'metalEnvironment:<mode>'.
		page.onMessage((message) => {
			if (typeof message !== 'string') return;
			const [what = '', value = ''] = message.split(':');
			if (what === 'material') {
				const make = byName[value];
				if (!make) throw new Error(`the sketch has no material '${value}'`);
				const second = value === 'secondSet';
				(second ? withSecondSet : mesh).setMaterial(make());
				mesh.setVisible(!second);
				withSecondSet.setVisible(second);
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
