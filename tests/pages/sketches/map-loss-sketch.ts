// One quad fills the canvas with a single image texture, for the map-after-GPU-loss test. The map
// is magenta and the material's color is white, so a test that reads the frame's middle pixel tells
// the map from the material's color alone by the green channel: the map draws low green, and the
// fallback draws white. `?from=file` loads the map from a file, and `?from=progressive` loads that
// file with a reduced first map. `?file=` names the file, which the sketch otherwise makes itself.
// `?from=data` makes the map from data that a function makes again, and `?from=wrong` gives that
// function data of another size. `?from=light` gives the magenta to a light map with a direction, on a surface that no other light reaches. `?from=environment` and
// `?from=cube` show a magenta background from a file, `?from=table` and `?from=numbers` turn every
// color magenta with a color grading table, and `?from=probes` lights a surface with a probe grid.
// `?from=stars` shows a night sky whose star map has magenta light between the stars.
import { defineSketch } from '@null3d/engine';
import { blobUrl, lightMapUrl } from '../lib/light-map-files';

const params = new URL(import.meta.url).searchParams;
const FROM = params.get('from');

/** Texels on each side of the map. */
const SIZE = 64;
/** The map's color, one texel after another: magenta. */
const MAP_COLOR = [255, 0, 255, 255];

/** The camera's exposure for the faint light between the stars. */
const STARS_EXPOSURE = 100;

/** The texels of a map of one solid color, for a side of `size` texels. */
function solid(size: number, color: readonly number[]): Uint8ClampedArray<ArrayBuffer> {
	const data = new Uint8ClampedArray(size * size * color.length);
	for (let texel = 0; texel < size * size; texel++) data.set(color, texel * color.length);
	return data;
}

/** The map's image: one solid color, made in code so the page needs no asset file. */
function image(): Promise<ImageBitmap> {
	return createImageBitmap(new ImageData(solid(SIZE, MAP_COLOR), SIZE, SIZE), {
		premultiplyAlpha: 'none',
		colorSpaceConversion: 'none',
	});
}

/** The address of a file that holds the map's image. */
async function file(): Promise<string> {
	const canvas = new OffscreenCanvas(SIZE, SIZE);
	canvas.getContext('2d')?.drawImage(await image(), 0, 0);
	return URL.createObjectURL(await canvas.convertToBlob());
}

/** The base64 text of a list of 32-bit floats, as a baked light file holds one. */
const floats = (values: number[]) =>
	btoa(String.fromCharCode(...new Uint8Array(new Float32Array(values).buffer)));

/** The address of a grid of two probes a side, whose bounce light is magenta from every way. */
function probesUrl(): string {
	const probes = Array.from({ length: 8 });
	const grid = {
		format: 'null3d.baked-light',
		version: 1,
		kind: 'probe-grid',
		origin: [-4, -4, -4],
		spacing: [8, 8, 8],
		counts: [2, 2, 2],
		coefficients: floats(probes.flatMap(() => [6, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
		validity: floats(probes.map(() => 1)),
		skyVisibility: floats(probes.map(() => 0)),
	};
	return blobUrl(new TextEncoder().encode(JSON.stringify(grid)), 'application/json');
}

/** Texels along each side of the environment map's faces. */
const FACE = 8;

/** The address of an environment map of one level: a KTX2 cube of magenta shared-exponent texels. */
function environmentUrl(): string {
	const sh = Array(27).fill(0);
	const notes = new TextEncoder().encode(
		`null3d.environment\0${JSON.stringify({ version: 1, sh })}\0`,
	);
	const padded = Math.ceil(notes.length / 4) * 4;
	const [start, length] = [108 + padded, 6 * FACE * FACE * 4];
	const bytes = new Uint8Array(start + length);
	const view = new DataView(bytes.buffer);
	bytes.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
	// The header's words by their place: the format, the size, the faces, the levels, and where the
	// key-value data lies.
	for (const [at, word] of [
		[12, 123],
		[16, 4],
		[20, FACE],
		[24, FACE],
		[36, 6],
		[40, 1],
		[56, 104],
		[60, 4 + padded],
		[104, notes.length],
	] as const)
		view.setUint32(at, word, true);
	bytes.set(notes, 108);
	view.setBigUint64(80, BigInt(start), true);
	view.setBigUint64(88, BigInt(length), true);
	// Red and blue of 1 in nine bits each, with the exponent that they share.
	const magenta = 256 + 256 * 2 ** 18 + 16 * 2 ** 27;
	for (let at = start; at < bytes.length; at += 4) view.setUint32(at, magenta, true);
	return blobUrl(bytes, 'image/ktx2');
}

/** A color grading table that turns every color magenta: its numbers, and the address of its file. */
const TABLE = Array.from({ length: 8 }, () => [1, 0, 1]);
const tableUrl = () =>
	`${blobUrl(new TextEncoder().encode(`LUT_3D_SIZE 2\n${TABLE.map((row) => row.join(' ')).join('\n')}\n`), 'text/plain')}`;

export default defineSketch(async (ctx) => {
	const { scene, assets, materials, geometry, textures, quality, post } = ctx;
	quality.set({ minRenderScale: 1, maxRenderScale: 1 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 10,
			position: [0, 0, 2],
			target: [0, 0, 0],
		}),
	);
	if (FROM === 'stars') {
		const glow = { width: 8, height: 8, data: solid(8, MAP_COLOR) };
		quality.set({ physicalSky: true });
		post.set({ exposure: STARS_EXPOSURE, toneMapping: 'none', bloom: false });
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 45, position: [0, 0, 0], target: [0, 1, -1] }),
		);
		const starMap = await assets.starMapFromData([0, 60, 1, 6500], { glow });
		scene.setBackground({
			atmosphere: { sunPosition: [0, -1, 0], moonIntensity: 0, stars: 1, starMap },
		});
		return;
	}
	const mesh = geometry.plane({ width: 4, height: 4 });
	if (FROM === 'environment') {
		scene.setBackground(await assets.loadEnvironment(environmentUrl()));
		return;
	}
	if (FROM === 'cube') {
		const face = await file();
		scene.setBackground(await assets.loadCubemap(Array(6).fill(face)));
		return;
	}
	if (FROM === 'table' || FROM === 'numbers') {
		const table = { size: 2, data: TABLE.flat() };
		post.set({
			lut: FROM === 'table' ? await assets.loadLut(tableUrl()) : await assets.lutFromData(table),
		});
		scene.createMesh({ mesh, material: materials.unlit({ color: '#ffffff' }) });
		return;
	}
	if (FROM === 'probes') {
		scene.setLightProbeGrid(await assets.loadLightProbeGrid(probesUrl()));
		scene.createMesh({ mesh, material: materials.standard({ color: '#ffffff' }) });
		return;
	}
	if (FROM === 'light') {
		const light = await assets.loadLightMap(
			lightMapUrl({
				width: SIZE,
				height: SIZE,
				radiance: new Uint8Array(solid(SIZE, MAP_COLOR.slice(0, 3))),
				direction: new Uint8Array(solid(SIZE / 2, [128, 128, 255])),
			}),
			{ uvSet: 0 },
		);
		scene.createMesh({
			mesh,
			material: materials.standard({
				color: '#ffffff',
				lightMap: light.texture,
				lightMapIntensity: 3,
			}),
		});
		return;
	}
	const data = () => solid(SIZE, MAP_COLOR);
	const remake = FROM === 'wrong' ? () => solid(SIZE / 2, MAP_COLOR) : data;
	const map =
		FROM === null
			? textures.fromImageBitmap(await image(), { mipmaps: false })
			: FROM === 'data' || FROM === 'wrong'
				? textures.fromData({ width: SIZE, height: SIZE, data: data(), remake })
				: await assets.loadTexture(params.get('file') ?? (await file()), {
						progressive: FROM === 'progressive',
					});
	scene.createMesh({ mesh, material: materials.unlit({ color: '#ffffff', map }) });
});
