// The ground's full material maps, packed into two texture arrays with one layer of the ground on
// each layer of the array. The first holds the color and the height; the second holds the normal,
// the roughness and the occlusion, which is every value that light needs. So the ground's material
// reads two texels for a layer where separate maps would take four or five, and the four layers
// take two of a material's texture slots.
import type { SketchContext, Texture } from '@null3d/engine';
import { LAYER_NAMES, type LayerTile, layerTile, type TerrainLayerName } from './layer-samples';

/**
 * A map that `terrainMaps` packs: four bytes for each texel, row by row from v = 0, or a decoded
 * image, which it scales to the maps' size. `assets.loadImageBitmap` gives such an image.
 *
 * @category api/terrain
 */
export type TerrainMapSource = Uint8Array | Uint8ClampedArray | ImageBitmap;

/**
 * One layer's own maps, for `terrainMaps` to pack.
 *
 * @category api/terrain
 */
export interface TerrainLayerMaps {
	/** The layer's color in sRGB. Its alpha holds the height, unless `height` gives one. */
	color: TerrainMapSource;
	/** The layer's height, in the red channel. The default is the color map's alpha. */
	height?: TerrainMapSource;
	/**
	 * The layer's tangent-space normals, as glTF stores them: green points toward rising v. Without
	 * them, the slope of the height gives the normals.
	 */
	normal?: TerrainMapSource;
	/**
	 * The layer's occlusion in red and its roughness in green, as glTF packs them. Without it, the
	 * height's hollows give the occlusion, and the roughness is 1.
	 */
	occlusionRoughness?: TerrainMapSource;
	/**
	 * How far the height rises, as a share of the tile's width, which sets how steep the normals
	 * that come from it are. The default is 0.03: a tile of 5 meters then rises by 15 centimeters.
	 */
	relief?: number;
}

/**
 * What `terrainMaps` packs.
 *
 * @category api/terrain
 */
export interface TerrainMapsOptions {
	/**
	 * The ground's layers in the splat map's order, from one to four: the name of a layer that the
	 * add-on makes in code, or maps of your own. The default is grass, soil, rock and snow, which is
	 * the order of the ground's default splat map.
	 */
	layers?: readonly (TerrainLayerName | TerrainLayerMaps)[];
	/** The texels along each side of every map. The default is 512. */
	size?: number;
	/** The seed of the layers made in code. The default is 1. */
	seed?: number;
}

/**
 * The packed maps of a ground's layers, for the `maps` option of `createTerrain`. `terrainMaps`
 * makes them, and two textures of several layers that you packed yourself serve as well.
 *
 * @category api/terrain
 */
export interface TerrainMaps {
	/** The layers' colors in sRGB, with their heights in alpha. */
	color: Texture;
	/**
	 * The layers' surfaces, in linear color: the normal's x in red and its y in green, the roughness
	 * in blue and the occlusion in alpha. Without it, the layers light as flat ground.
	 */
	surface?: Texture;
}

const DEFAULT_SIZE = 512;
const DEFAULT_RELIEF = 0.03;
/** How far around a texel the ground's hollows count, as a share of the tile's width. */
const HOLLOW_REACH = 1 / 48;
/** How strongly a hollow darkens, for each unit of height that it lies below its surroundings. */
const HOLLOW_DEPTH = 2.6;
/** The darkest that a hollow gets, since light still falls into it from above. */
const HOLLOW_FLOOR = 0.3;

const byte = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 255);

/** A map's texels at the size of the packed maps. */
function texelsOf(source: TerrainMapSource, size: number, name: string): ArrayLike<number> {
	if (ArrayBuffer.isView(source)) {
		if (source.length !== size * size * 4)
			throw new Error(
				`terrainMaps() got a ${name} map of ${source.length} bytes, but ${size} texels along each side need ${size * size * 4}. Set \`size\` to the map's own size.`,
			);
		return source;
	}
	const canvas = new OffscreenCanvas(size, size);
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('terrainMaps() could not read an image: no 2D canvas opened.');
	context.drawImage(source, 0, 0, size, size);
	return context.getImageData(0, 0, size, size).data;
}

/**
 * Blurs a tile's heights along its rows and turns the result on its side, with the tile's own
 * repeat past the edges. Two calls blur both ways and turn the tile back.
 */
function blurAndTurn(heights: Float32Array, size: number, reach: number): Float32Array {
	const out = new Float32Array(heights.length);
	const width = reach * 2 + 1;
	for (let row = 0; row < size; row++) {
		const start = row * size;
		let sum = 0;
		for (let k = -reach; k <= reach; k++) sum += heights[start + ((k + size) % size)] as number;
		for (let column = 0; column < size; column++) {
			out[column * size + row] = sum / width;
			sum +=
				(heights[start + ((column + reach + 1) % size)] as number) -
				(heights[start + ((column - reach + size) % size)] as number);
		}
	}
	return out;
}

/**
 * Writes the normals and the occlusion that a tile's heights give into packed surface texels from
 * `at` on. The slope comes from the eight texels around each one (Scharr's weights), which keeps
 * the steps of a height of one byte from showing.
 */
function surfaceFromHeight(
	out: Uint8Array,
	at: number,
	heights: Float32Array,
	size: number,
	relief: number,
): void {
	const reach = Math.min(Math.max(1, Math.round(size * HOLLOW_REACH)), Math.floor((size - 1) / 2));
	const around = reach > 0 ? blurAndTurn(blurAndTurn(heights, size, reach), size, reach) : heights;
	// A step of one texel is this share of the tile, and the weights of a side add up to 16.
	const steep = (relief * size) / 32;
	for (let row = 0; row < size; row++) {
		const here = row * size;
		const up = ((row + 1) % size) * size;
		const under = ((row + size - 1) % size) * size;
		for (let column = 0; column < size; column++) {
			const right = (column + 1) % size;
			const left = (column + size - 1) % size;
			const a = heights[under + left] as number;
			const b = heights[under + right] as number;
			const c = heights[up + left] as number;
			const d = heights[up + right] as number;
			const slopeU =
				(3 * (b - a) +
					10 * ((heights[here + right] as number) - (heights[here + left] as number)) +
					3 * (d - c)) *
				steep;
			const slopeV =
				(3 * (c - a) +
					10 * ((heights[up + column] as number) - (heights[under + column] as number)) +
					3 * (d - b)) *
				steep;
			const scale = 0.5 / Math.sqrt(slopeU * slopeU + slopeV * slopeV + 1);
			const texel = at + (here + column) * 4;
			out[texel] = byte(0.5 - slopeU * scale);
			out[texel + 1] = byte(0.5 - slopeV * scale);
			const hollow = (around[here + column] as number) - (heights[here + column] as number);
			out[texel + 3] = byte(Math.max(1 - Math.max(hollow, 0) * HOLLOW_DEPTH, HOLLOW_FLOOR));
		}
	}
}

/** Packs a layer that the add-on made in code. */
function packTile(tile: LayerTile, color: Uint8Array, surface: Uint8Array, at: number): void {
	const { size } = tile;
	surfaceFromHeight(surface, at, tile.height, size, tile.relief);
	for (let i = 0; i < size * size; i++) {
		const texel = at + i * 4;
		color[texel] = byte(tile.color[i * 3] as number);
		color[texel + 1] = byte(tile.color[i * 3 + 1] as number);
		color[texel + 2] = byte(tile.color[i * 3 + 2] as number);
		color[texel + 3] = byte(tile.height[i] as number);
		surface[texel + 2] = byte(tile.rough[i] as number);
	}
}

/** Packs a layer of the caller's own maps, and makes the maps that it leaves out. */
function packMaps(
	maps: TerrainLayerMaps,
	size: number,
	color: Uint8Array,
	surface: Uint8Array,
	at: number,
): void {
	const relief = maps.relief ?? DEFAULT_RELIEF;
	if (!(relief >= 0 && Number.isFinite(relief)))
		throw new Error(`terrainMaps() got the relief ${relief}, which is not a number of 0 or more.`);
	const colors = texelsOf(maps.color, size, 'color');
	const raised = maps.height ? texelsOf(maps.height, size, 'height') : undefined;
	const normals = maps.normal ? texelsOf(maps.normal, size, 'normal') : undefined;
	const packed = maps.occlusionRoughness
		? texelsOf(maps.occlusionRoughness, size, 'occlusionRoughness')
		: undefined;
	const texels = size * size;
	const heights = new Float32Array(texels);
	for (let i = 0; i < texels; i++) {
		const texel = i * 4;
		const height = (raised ? raised[texel] : colors[texel + 3]) as number;
		heights[i] = height / 255;
		color[at + texel] = colors[texel] as number;
		color[at + texel + 1] = colors[texel + 1] as number;
		color[at + texel + 2] = colors[texel + 2] as number;
		color[at + texel + 3] = height;
	}
	if (!normals || !packed) surfaceFromHeight(surface, at, heights, size, relief);
	for (let i = 0; i < texels; i++) {
		const texel = i * 4;
		if (normals) {
			surface[at + texel] = normals[texel] as number;
			surface[at + texel + 1] = normals[texel + 1] as number;
		}
		surface[at + texel + 2] = packed ? (packed[texel + 1] as number) : 255;
		if (packed) surface[at + texel + 3] = packed[texel] as number;
	}
}

/**
 * Packs the material maps of a ground's layers for the `maps` option of `createTerrain`: a color, a
 * height, a normal, a roughness and an occlusion for each layer. A name makes a layer in code, and
 * the same seed gives the same maps on every run. Maps of your own go beside it, and the height
 * gives the maps that you leave out. Call it once in the setup, and destroy both textures after the
 * terrain that draws with them.
 *
 * @category api/terrain
 */
export function terrainMaps(
	textures: SketchContext['textures'],
	options: TerrainMapsOptions = {},
): Required<TerrainMaps> {
	const { layers = ['grass', 'soil', 'rock', 'snow'], size = DEFAULT_SIZE, seed = 1 } = options;
	if (layers.length < 1 || layers.length > 4)
		throw new Error(
			`terrainMaps() got ${layers.length} layers, but a terrain takes one to four. The splat map has four channels.`,
		);
	if (!Number.isInteger(size) || size < 4 || size > textures.maxSize)
		throw new Error(
			`terrainMaps() got the size ${size}, which is not a whole number from 4 to ${textures.maxSize}.`,
		);
	const bytes = size * size * 4;
	// A texture of one layer is a plain texture, and the ground's material reads a texture array.
	const depth = Math.max(layers.length, 2);
	const color = new Uint8Array(bytes * depth);
	const surface = new Uint8Array(bytes * depth);
	layers.forEach((layer, k) => {
		if (typeof layer !== 'string') packMaps(layer, size, color, surface, bytes * k);
		else if (LAYER_NAMES.includes(layer))
			packTile(layerTile(layer, size, seed + k * 101), color, surface, bytes * k);
		else
			throw new Error(
				`terrainMaps() got the layer ${layer}, but it makes ${LAYER_NAMES.join(', ')}. Give maps of your own for another.`,
			);
	});
	const pack = (data: Uint8Array, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({
			width: size,
			height: size,
			depth,
			data,
			colorSpace,
			wrap: 'repeat',
			mipmaps: true,
			anisotropy: 8,
		});
	return { color: pack(color, 'srgb'), surface: pack(surface, 'linear') };
}
