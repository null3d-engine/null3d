// The terrain add-on's full material maps, in hold mode: a shore under a cliff, with grass, soil,
// rock and sand that each carry a color, a height, a normal, a roughness and an occlusion. The low
// sun rakes the ground, so the normals show; the cliff maps its layers from the sides; wide patches
// vary the slopes; and the ground darkens and shines toward the water line.
//
// Each switch turns one part off, so a test compares the part with its absence: `surface=off`
// drops the normals, the roughness and the occlusion, `variation=off` the patches, `wetness=off`
// the wet ground, `steep=off` the maps from the sides, and `repeat=on` shows the maps' repeat,
// `far=off` the far tile of the cliff's rock.
// `layers=files` packs two layers of maps given as texels, as a page does with maps of its own, and
// `layers=images` gives the same texels as decoded images. `normals=file` gives those layers their
// normals as an image file whose green points to its top, as glTF stores them, and `normals=wrong`
// turns that green over. `heights=low` sinks the hollows of these maps to a height of zero.
// `weights=small` writes a tenth of every layer's weight.
import { defineSketch, type SketchContext } from '@null3d/engine';
import {
	createTerrain,
	type SplatFunction,
	type TerrainLayerMaps,
	type TerrainMapSource,
	terrainMaps,
} from '@null3d/terrain';
import { ground, light, SIZE, splat, WATER } from './terrain-maps-ground';

const switches = new URL(import.meta.url).searchParams;
const off = (name: string) => switches.get(name) === 'off';
const FILES = switches.get('layers') === 'files' || switches.get('layers') === 'images';
const NORMALS = switches.get('normals');
const FLOOR = switches.get('heights') === 'low' ? 0 : 60;
const RELIEF = 0.05;

/** The height of a layer's studs at a texel, as a byte. */
function studHeight(size: number, column: number, row: number): number {
	const u = ((column / size) * 4) % 1;
	const v = ((row / size) * 4) % 1;
	const stud = Math.max(0, 1 - 9 * ((u - 0.5) ** 2 + (v - 0.5) ** 2));
	return Math.round(FLOOR + 190 * Math.sqrt(stud));
}

/** The texels of an image as a decoded image that keeps its color where its alpha is low. */
function decoded(texels: Uint8Array, size: number): Promise<ImageBitmap> {
	const image = new ImageData(new Uint8ClampedArray(texels), size, size);
	return createImageBitmap(image, { premultiplyAlpha: 'none' });
}

/** The studs' normals, written to an image file from its top row down and loaded as a page does. */
async function normalFile(ctx: SketchContext, size: number): Promise<ImageBitmap> {
	const image = new ImageData(size, size);
	const wrap = (texel: number) => (texel + size) % size;
	const steep = (RELIEF * size) / 510;
	for (let row = 0; row < size; row++)
		for (let column = 0; column < size; column++) {
			const at = (c: number, r: number) => studHeight(size, wrap(c), wrap(r));
			const x = (at(column - 1, row) - at(column + 1, row)) * steep;
			const y = (at(column, row - 1) - at(column, row + 1)) * steep;
			const scale = 127.5 / Math.hypot(x, y, 1);
			const green = NORMALS === 'wrong' ? -y : y;
			// The row nearest v = 1 is the file's top row.
			image.data.set(
				[127.5 + x * scale, 127.5 + green * scale, 127.5 + scale, 255],
				((size - 1 - row) * size + column) * 4,
			);
		}
	const canvas = new OffscreenCanvas(size, size);
	canvas.getContext('2d')?.putImageData(image, 0, 0);
	const url = URL.createObjectURL(await canvas.convertToBlob());
	const loaded = await ctx.assets.loadImageBitmap(url, { colorSpace: 'linear' });
	URL.revokeObjectURL(url);
	return loaded;
}

/** A layer of maps made here: studs in rows over a flat color, with the height in alpha. */
async function studs(
	size: number,
	color: readonly [number, number, number],
	normal: TerrainMapSource | undefined,
): Promise<TerrainLayerMaps> {
	const texels = new Uint8Array(size * size * 4);
	for (let i = 0; i < size * size; i++) {
		texels.set(color, i * 4);
		texels[i * 4 + 3] = studHeight(size, i % size, Math.floor(i / size));
	}
	const images = switches.get('layers') === 'images';
	return { color: images ? await decoded(texels, size) : texels, normal, relief: RELIEF };
}

/** The ground's weights at a tenth of their size, whose sum is far below one. */
const smallSplat: SplatFunction = (x, z, out) => {
	splat(x, z, out);
	for (let k = 0; k < 4; k++) out[k] = (out[k] as number) * 0.1;
};

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	light(scene);
	const high = switches.get('view') === 'high';
	const eye: [number, number, number] = high ? [-30, 70, 110] : [-34, 4.2, 40];
	const camera = scene.createPerspectiveCamera({
		fov: 52,
		near: 0.2,
		far: 900,
		position: eye,
		target: high ? [0, 0, -10] : [4, 2.2, 14],
	});
	scene.setActiveCamera(camera);

	const size = Number(switches.get('size') ?? 256);
	const normal = NORMALS ? await normalFile(ctx, size) : undefined;
	const packed = terrainMaps(ctx.textures, {
		size,
		seed: 3,
		layers: FILES
			? [
					await studs(size, [96, 116, 60], normal),
					'soil',
					await studs(size, [128, 120, 112], normal),
					'sand',
				]
			: ['grass', 'soil', 'rock', 'sand'],
	});
	const hideRepeat = switches.get('repeat') !== 'on';
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: ground,
		resolution: 257,
		splat: switches.get('weights') === 'small' ? smallSplat : splat,
		splatResolution: 512,
		maps: off('surface') ? { color: packed.color } : packed,
		layers: [
			{ tile: 3, hideRepeat },
			{ tile: 4, hideRepeat },
			{
				tile: 9,
				farTile: switches.get('far') === 'off' ? undefined : 60,
				hideRepeat,
				porosity: 0.6,
			},
			{ tile: 4, hideRepeat },
		],
		steepFaces: !off('steep'),
		variation: !off('variation'),
		wetness: off('wetness') ? undefined : { height: WATER, band: 1.6 },
		maxLevel: 5,
		castShadows: switches.get('shadows') === 'on',
		camera,
	});
	terrain.update(eye);
	await terrain.ready;
	return {};
});
