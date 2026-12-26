// The picture of the ground that a grounded object reads: for each place, how high the ground lies,
// which layers of maps cover it and how it is tinted. The maps themselves are the ground's own, so
// the picture holds none of their detail and stays small.
import type { Texture } from '../scene/textures';
import type { SketchContext } from '../sketch/define-sketch';

/**
 * How one layer of the ground reads its maps. The layers of `createTerrain` have this shape.
 *
 * @category api/ground
 */
export interface GroundLayer {
	/** The meters that one repeat of the maps covers. The default is 8, as on a terrain. */
	readonly tile?: number;
	/** The layer's roughness, from 0 to 1, which multiplies its roughness map. The default is 1. */
	readonly roughness?: number;
	/** How strongly the layer's normals tilt the light, from 0 to 2. The default is 1. */
	readonly normalStrength?: number;
}

/**
 * The ground's tiled maps, as `terrainMaps` packs them: two texture arrays with one layer for each
 * layer of the ground.
 *
 * @category api/ground
 */
export interface GroundMaps {
	/** The layers' colors in sRGB, with their heights in alpha. */
	readonly color: Texture;
	/**
	 * The layers' surfaces, in linear color: the normal's x in red and its y in green, the roughness
	 * in blue and the occlusion in alpha. Without it, the layers light as flat ground.
	 */
	readonly surface?: Texture;
}

/**
 * What a picture is made from: the ground's height and layers at each place, and its maps.
 * `terrain.ground()` gives one for a terrain.
 *
 * @category api/ground
 */
export interface GroundSource {
	/** The height of the ground at a point, in meters. */
	readonly height: (x: number, z: number) => number;
	/** The ground's tiled maps, which the objects wear at their foot. */
	readonly maps: GroundMaps;
	/** How each layer reads the maps, from one to four, in the maps' order. */
	readonly layers: readonly GroundLayer[];
	/**
	 * The weight of each layer at a point, written into `out`. The default covers the ground with the
	 * first layer.
	 */
	readonly weights?: (x: number, z: number, out: number[]) => void;
	/**
	 * What the ground multiplies its maps by at a point, written into `out`: a linear red, green and
	 * blue from 0 to 2, and a factor of the roughness from 0 to 1. `out` starts as 1, 1, 1, 1, which
	 * is the default.
	 */
	readonly tint?: (x: number, z: number, out: number[]) => void;
	/**
	 * How wet the ground is at a point, from 0 to 1. Water darkens the maps, and it gathers in their
	 * low texels first. The default is dry ground.
	 */
	readonly wetness?: (x: number, z: number) => number;
}

/**
 * The options of `groundPicture`: the ground, and the square of it that the picture covers.
 *
 * @category api/ground
 */
export interface GroundPictureOptions extends GroundSource {
	/** The width and depth of the square that the picture covers, in meters. */
	readonly size: number;
	/** The middle of that square, as x and z. The default is the origin. */
	readonly center?: readonly [x: number, z: number];
	/**
	 * The samples along each side, from 2 up, with the outermost on the square's edges. The default
	 * is 256.
	 */
	readonly resolution?: number;
}

/**
 * A picture of the ground, for `groundedMaterial` and for materials of your own. `groundPicture`
 * makes one.
 *
 * @category api/ground
 */
export interface GroundPicture {
	/** The ground's maps, which the caller destroys. */
	readonly maps: GroundMaps;
	/** How each layer reads the maps. */
	readonly layers: readonly GroundLayer[];
	/** The picture's two textures, for the `textures` of a custom material. */
	readonly textures: {
		/**
		 * A texture array of two layers. The first holds the ground's height in red and green, which
		 * add up, and its slope along x and z in blue and alpha. The second holds the weights of the
		 * second, third and fourth layers of maps, and the wetness in alpha.
		 */
		readonly groundHeights: Texture;
		/** Half of the tint in sRGB, with the factor of the roughness in alpha. */
		readonly groundTints: Texture;
	};
	/** Where the picture lies, for the `uniforms` of a custom material. */
	readonly uniforms: {
		/** The offset and the scale that turn a place's x and z into the picture's coordinates. */
		readonly groundArea: readonly [number, number, number, number];
		/** The height that the picture's heights count from. */
		readonly groundBase: number;
	};
	/** Frees the picture's two textures. Destroy the materials that read them first. */
	destroy(): void;
}

/** The default samples along each side. */
const DEFAULT_RESOLUTION = 256;
/**
 * The step of a height's coarse part, in meters. A half float holds its multiples exactly far past
 * any ground's range, and the fine part that is left to it is exact to a millimeter.
 */
const COARSE = 4;
/** The largest tint that a texel holds. */
const TINT_RANGE = 2;

/** The steps of the table that turns linear values into bytes, fine enough to miss none by one. */
const SRGB_STEPS = 8192;

/** The sRGB byte of each step of a linear value from 0 to 1. */
function srgbTable(): Uint8Array {
	return Uint8Array.from({ length: SRGB_STEPS + 1 }, (_, step) => {
		const v = step / SRGB_STEPS;
		return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
	});
}

/** The texels of a picture, and the height that they count from. */
export interface PictureTexels {
	/** The heights and the slopes of every place, and then the layers' weights and the wetness. */
	readonly heights: Float32Array;
	readonly tints: Uint8Array;
	readonly base: number;
}

/** Samples the ground into the picture's texels. Heights count from the middle of their range. */
export function pictureTexels(
	{ height, weights, tint, wetness }: Omit<GroundSource, 'maps' | 'layers'>,
	size: number,
	[middleX, middleZ]: readonly [number, number],
	resolution: number,
): PictureTexels {
	const count = resolution * resolution;
	const heights = new Float32Array(count * 8);
	const tints = new Uint8Array(count * 4);
	const lies = new Float64Array(count);
	const step = size / (resolution - 1);
	const srgb = srgbTable();
	const shares = [1, 0, 0, 0];
	const shade = [1, 1, 1, 1];
	let low = Number.POSITIVE_INFINITY;
	let high = Number.NEGATIVE_INFINITY;
	let x = 0;
	let z = 0;
	const finite = (value: number, name: string): number => {
		if (!Number.isFinite(value))
			throw new Error(
				`groundPicture() got the ${name} ${value} at x ${x} and z ${z}, which is not a finite number.`,
			);
		return value;
	};
	for (let row = 0; row < resolution; row++) {
		z = middleZ - size / 2 + row * step;
		for (let column = 0; column < resolution; column++) {
			x = middleX - size / 2 + column * step;
			const place = row * resolution + column;
			const at = place * 4;
			const cover = count * 4 + at;
			const y = finite(height(x, z), 'height');
			low = Math.min(low, y);
			high = Math.max(high, y);
			lies[place] = y;
			if (weights) {
				shares.fill(0);
				weights(x, z, shares);
				let total = 0;
				for (let k = 0; k < 4; k++) total += Math.max(finite(shares[k] as number, 'weight'), 0);
				// A place with no weight at all wears the first layer.
				const part = total > 0 ? 1 / total : 0;
				for (let k = 1; k < 4; k++)
					heights[cover + k - 1] = Math.max(shares[k] as number, 0) * part;
			}
			if (wetness) heights[cover + 3] = Math.min(Math.max(finite(wetness(x, z), 'wetness'), 0), 1);
			if (tint) {
				shade.fill(1);
				tint(x, z, shade);
			}
			for (let k = 0; k < 3; k++) {
				const part = Math.min(Math.max(finite(shade[k] as number, 'tint') / TINT_RANGE, 0), 1);
				tints[at + k] = srgb[Math.round(part * SRGB_STEPS)] as number;
			}
			tints[at + 3] = Math.round(
				Math.min(Math.max(finite(shade[3] as number, 'tint'), 0), 1) * 255,
			);
		}
	}
	const base = (low + high) / 2;
	const last = resolution - 1;
	for (let row = 0; row < resolution; row++)
		for (let column = 0; column < resolution; column++) {
			const place = row * resolution + column;
			const rise = (lies[place] as number) - base;
			const coarse = Math.round(rise / COARSE) * COARSE;
			heights[place * 4] = coarse;
			heights[place * 4 + 1] = rise - coarse;
			const left = column > 0 ? 1 : 0;
			const right = column < last ? 1 : 0;
			const back = row > 0 ? 1 : 0;
			const front = row < last ? 1 : 0;
			heights[place * 4 + 2] =
				((lies[place + right] as number) - (lies[place - left] as number)) /
				((left + right) * step);
			heights[place * 4 + 3] =
				((lies[place + front * resolution] as number) -
					(lies[place - back * resolution] as number)) /
				((back + front) * step);
		}
	return { heights, tints, base };
}

/**
 * Makes a picture of the ground for objects that blend into it. It samples the ground once, so the
 * ground must hold still. Only the maps carry detail; the picture says where they lie, how high the
 * ground is and how it is tinted.
 *
 * @category api/ground
 */
export function groundPicture(
	{ textures }: Pick<SketchContext, 'textures'>,
	options: GroundPictureOptions,
): GroundPicture {
	const { maps, layers, size, center = [0, 0], resolution = DEFAULT_RESOLUTION } = options;
	if (!maps?.color)
		throw new Error(
			"groundPicture() got no `maps`. An object can only blend into the ground with the ground's own tiled maps: pass the ones that the ground draws with, as terrainMaps() packs them.",
		);
	if (!layers || layers.length < 1 || layers.length > 4)
		throw new Error(`groundPicture() got ${layers?.length ?? 0} layers, but it takes one to four.`);
	if (maps.color.depth < layers.length)
		throw new Error(
			`groundPicture() got ${layers.length} layers, but its maps hold ${maps.color.depth}.`,
		);
	if (maps.surface && maps.surface.depth < layers.length)
		throw new Error(
			`groundPicture() got ${layers.length} layers, but its surface maps hold ${maps.surface.depth}.`,
		);
	if (!(size > 0 && Number.isFinite(size)))
		throw new Error(`groundPicture() got the size ${size}, which is not a number above 0.`);
	if (!Number.isInteger(resolution) || resolution < 2 || resolution > textures.maxSize)
		throw new Error(
			`groundPicture() got the resolution ${resolution}, which is not a whole number from 2 to ${textures.maxSize}.`,
		);
	const sample = () => pictureTexels(options, size, center, resolution);
	const texels = sample();
	const groundHeights = textures.fromData({
		width: resolution,
		height: resolution,
		depth: 2,
		format: 'rgba16float',
		data: texels.heights,
		remake: () => sample().heights,
		wrap: 'clamp',
	});
	const groundTints = textures.fromData({
		width: resolution,
		height: resolution,
		data: texels.tints,
		remake: () => sample().tints,
		colorSpace: 'srgb',
		wrap: 'clamp',
		mipmaps: true,
	});
	// The outermost samples lie on the square's edges, and a texture's lie half a texel inside its.
	const scale = (resolution - 1) / (resolution * size);
	const offset = (middle: number) => 0.5 - middle * scale;
	return {
		maps,
		layers,
		textures: { groundHeights, groundTints },
		uniforms: {
			groundArea: [offset(center[0]), offset(center[1]), scale, scale],
			groundBase: texels.base,
		},
		destroy() {
			groundHeights.destroy();
			groundTints.destroy();
		},
	};
}
