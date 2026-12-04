// A split light map whose direction varies across the quad, drawn with a normal map, so the
// shader's direction branch changes the picture: the plain material reads the radiance alone, and
// the directional material reads the direction in the light map texture's second mip level and
// weights the baked light by the normal. The page builds the light map in code as the baked light
// format's two binary payloads and a metadata file, so no reference image is kept. The page swaps
// the materials and compares the frames that the engine reads back. The same payloads also load at
// a bake's scale, which an 8-bit map applies where materials sample it, beside the map at scale 1
// with the scale in the material's intensity: the two must draw the same frame. The scaled map
// without its direction also draws beside the same radiance stored as scaled half floats, which is
// how a light map at a scale loads without an 8-bit texture. A large map at the same scale reports
// the bytes that its texture takes.
import { type Assets, defineSketch, type Material, type Mesh } from '@null3d/engine';

/** The radiance's texels along each side. The direction level is half of it. */
const SIZE = 64;
/** The direction's texels along each side: the radiance's second mip level. */
const LEVEL = SIZE / 2;
/** A calibrated bake's scale of its radiance's linear values. */
const BAKE_SCALE = 0.261;
/** The texels along each side of the large light map, whose texture's bytes the page reports. */
const LARGE_SIZE = 4096;

/** A blob URL for some bytes, which the asset loader downloads. */
function blobUrl(bytes: Uint8Array, type: string): string {
	return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
}

/**
 * The radiance, a warm gray that varies a little across the map, so the light map lights the quad
 * wherever the direction does not.
 */
function radianceBytes(): Uint8Array {
	const bytes = new Uint8Array(SIZE * SIZE * 3);
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const at = (y * SIZE + x) * 3;
			const glow = 0.55 + 0.15 * Math.sin((x / SIZE) * Math.PI * 2);
			bytes[at] = Math.round((0.9 * glow + 0.1) * 255);
			bytes[at + 1] = Math.round((0.8 * glow + 0.1) * 255);
			bytes[at + 2] = Math.round((0.6 * glow + 0.1) * 255);
		}
	}
	return bytes;
}

/**
 * The light's direction per direction texel, as three signed bytes of 127. It turns about z across
 * the map, so a normal that tilts in x faces the light at some texels and away at others.
 */
function directionBytes(): Uint8Array {
	const bytes = new Uint8Array(LEVEL * LEVEL * 3);
	for (let y = 0; y < LEVEL; y++) {
		for (let x = 0; x < LEVEL; x++) {
			const across = (x / (LEVEL - 1)) * 2 - 1;
			const down = (y / (LEVEL - 1)) * 2 - 1;
			const [nx, ny, nz] = unit(across * 0.9, down * 0.35, 0.55);
			const at = (y * LEVEL + x) * 3;
			bytes[at] = Math.round(nx * 127) & 0xff;
			bytes[at + 1] = Math.round(ny * 127) & 0xff;
			bytes[at + 2] = Math.round(nz * 127) & 0xff;
		}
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
	const bytes = new Uint8Array(SIZE * SIZE * 4);
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const slope = Math.cos((x / SIZE) * Math.PI * 8) * 0.9;
			const [nx, ny, nz] = unit(slope, 0, 1);
			const at = (y * SIZE + x) * 4;
			bytes[at] = Math.round((nx * 0.5 + 0.5) * 255);
			bytes[at + 1] = Math.round((ny * 0.5 + 0.5) * 255);
			bytes[at + 2] = Math.round((nz * 0.5 + 0.5) * 255);
			bytes[at + 3] = 255;
		}
	}
	return bytes;
}

/** The half float closest to `value`, for a value of 0 to 1 that needs no subnormal. */
function toHalf(value: number): number {
	if (value < 2 ** -14) return Math.round(value * 2 ** 24);
	const exponent = Math.floor(Math.log2(value));
	let mantissa = Math.round((value / 2 ** exponent - 1) * 1024);
	let biased = exponent + 15;
	if (mantissa === 1024) {
		mantissa = 0;
		biased++;
	}
	return (biased << 10) | mantissa;
}

/** The linear value of an sRGB byte. */
function linearOf(byte: number): number {
	const c = byte / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * The radiance as an `rgba16float` payload of its linear values times `scale`, in half floats: the
 * texels that an 8-bit map at that scale holds when its load stores the scaled values.
 */
function scaledHalfBytes(scale: number): Uint8Array {
	const source = radianceBytes();
	const halves = new Uint16Array(SIZE * SIZE * 4);
	for (let from = 0, at = 0; at < halves.length; at += 4, from += 3) {
		for (let c = 0; c < 3; c++)
			halves[at + c] = toHalf(linearOf(source[from + c] as number) * scale);
		halves[at + 3] = toHalf(1);
	}
	return new Uint8Array(halves.buffer);
}

/**
 * The metadata file of a split 8-bit light map of `size` texels a side at `scale`, whose payloads
 * lie at the blob addresses `radiance` and `direction`, as a blob address of its own.
 */
function metadataUrl(size: number, scale: number, radiance: string, direction: string): string {
	return blobUrl(
		new TextEncoder().encode(
			JSON.stringify({
				format: 'null3d.baked-light',
				version: 2,
				kind: 'light-map',
				width: size,
				height: size,
				encoding: 'rgb8',
				scale,
				directionWidth: size / 2,
				directionHeight: size / 2,
				radianceFile: radiance,
				directionFile: direction,
			}),
		),
		'application/json',
	);
}

/**
 * Loads a 4096 x 4096 8-bit light map at the bake's scale, with its direction, and gives the bytes
 * that its texture takes, as the engine core counts them, and destroys the texture.
 */
async function largeLightMapBytes(assets: Assets): Promise<number> {
	const radiance = blobUrl(
		new Uint8Array(LARGE_SIZE * LARGE_SIZE * 3).fill(128),
		'application/octet-stream',
	);
	const direction = blobUrl(new Uint8Array((LARGE_SIZE / 2) ** 2 * 3), 'application/octet-stream');
	const map = await assets.loadLightMap(metadataUrl(LARGE_SIZE, BAKE_SCALE, radiance, direction));
	const bytes = map.texture.bytes;
	map.texture.destroy();
	return bytes;
}

/** A quad of the view: positions, normals and texture coordinates, and its two triangles. */
function quad() {
	const positions = new Float32Array([-1.2, -0.7, 0, 1.2, -0.7, 0, -1.2, 0.7, 0, 1.2, 0.7, 0]);
	const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
	const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
	const indices = new Uint16Array([0, 1, 3, 0, 3, 2]);
	return { positions, normals, uvs, indices };
}

/**
 * The radiance bytes at the light map's size, as an sRGB direction map: the picture that a shader
 * draws if it samples the light map's level 0 as the direction. It carries two levels so it shares
 * the light map's texture array, which the distinct direction path requires; only its top level is
 * read.
 */
function wrongDirectionTexels(): Uint8Array {
	const source = radianceBytes();
	const top = new Uint8Array(SIZE * SIZE * 4);
	for (let from = 0, at = 0; at < top.length; at += 4, from += 3) {
		top[at] = source[from] as number;
		top[at + 1] = source[from + 1] as number;
		top[at + 2] = source[from + 2] as number;
		top[at + 3] = 255;
	}
	// The second level is the half-size level a mip chain holds. Only the top level is read.
	const half = SIZE / 2;
	const texels = new Uint8Array(top.length + half * half * 4);
	texels.set(top, 0);
	return texels;
}

export default defineSketch(
	async ({ scene, materials, geometry, textures, assets, quality, page }) => {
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

		// The split light map: a metadata file that names the radiance and direction payloads, each of
		// which lies at its blob address. The direction payload's side is the second mip level's.
		const radiance = blobUrl(radianceBytes(), 'application/octet-stream');
		const direction = blobUrl(directionBytes(), 'application/octet-stream');
		// The same payloads also load at the bake's scale, which the texture keeps in its 8-bit bytes,
		// and the radiance loads as the scaled half floats of a map without an 8-bit texture.
		const halfMetadata = blobUrl(
			new TextEncoder().encode(
				JSON.stringify({
					format: 'null3d.baked-light',
					version: 2,
					kind: 'light-map',
					width: SIZE,
					height: SIZE,
					encoding: 'rgba16float',
					radianceFile: blobUrl(scaledHalfBytes(BAKE_SCALE), 'application/octet-stream'),
				}),
			),
			'application/json',
		);
		const [map, scaledMap, halfMap] = await Promise.all([
			assets.loadLightMap(metadataUrl(SIZE, 1, radiance, direction)),
			assets.loadLightMap(metadataUrl(SIZE, BAKE_SCALE, radiance, direction)),
			assets.loadLightMap(halfMetadata),
		]);
		const normalMap = textures.fromData({
			width: SIZE,
			height: SIZE,
			colorSpace: 'linear',
			data: normalBytes(),
		});
		// The radiance read as a direction, through the distinct-texture layer path. It carries two
		// levels so it shares the light map's array, and only its top level is read. If the mip path
		// read level 0 instead of the direction's level 1, its frame would equal this one.
		const wrongDirection = textures.fromDataLevels(
			{
				width: SIZE,
				height: SIZE,
				depth: 1,
				levels: 2,
				format: 'rgba8unorm',
				colorSpace: 'srgb',
				texels: wrongDirectionTexels(),
			},
			{},
			'lightmap-direction',
		);

		const look = { color: '#ffffff', roughness: 1, metalness: 0, lightMap: map.texture, normalMap };
		const plain = materials.standard(look);
		const directional = materials.standard({ ...look, lightMapDirection: map.directionTexture });
		const wrong = materials.standard({ ...look, lightMapDirection: wrongDirection });
		// The scaled map at its own intensity, and the map at scale 1 with the scale in the material.
		const scaled = materials.standard({
			...look,
			lightMap: scaledMap.texture,
			lightMapDirection: scaledMap.directionTexture,
		});
		const reference = materials.standard({
			...look,
			lightMapDirection: map.directionTexture,
			lightMapIntensity: BAKE_SCALE,
		});
		// The scaled map's radiance alone, and the same light in scaled half floats.
		const scaledPlain = materials.standard({ ...look, lightMap: scaledMap.texture });
		const halfPlain = materials.standard({ ...look, lightMap: halfMap.texture });
		const quads: Mesh[] = [
			scene.createMesh({ mesh: geometry.fromArrays(quad()), material: plain }),
		];

		page.post('ready', {
			sameTexture: map.texture === map.directionTexture,
			width: map.width,
			height: map.height,
			direction: map.direction?.length ?? 0,
			scale: scaledMap.scale,
			scaledFormat: `${scaledMap.texture.format} ${scaledMap.texture.colorSpace}`,
			scaledBytes: scaledMap.texture.bytes,
		});
		const byMessage: Record<string, Material> = {
			direction: directional,
			wrong,
			plain,
			scaled,
			reference,
			scaledPlain,
			halfPlain,
		};
		page.onMessage((message) => {
			if (message === 'large') {
				void largeLightMapBytes(assets).then((bytes) => page.post('large', bytes));
				return;
			}
			const material = typeof message === 'string' ? byMessage[message] : undefined;
			if (!material) return;
			for (const mesh of quads) mesh.setMaterial(material);
			void scene.warmUp().then(() => page.post('settled'));
		});
	},
);
