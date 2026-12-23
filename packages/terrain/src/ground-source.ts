// What the ground hands to objects that blend into it: its height, its layers' weights and maps, and
// the broad tint that its patches and its wetness give each place. The shapes are those of
// `groundPicture` in the engine's ground entry, which the terrain never imports, so a page without
// grounded objects loads none of it.
import type { Heightfield } from './heightfield';
import type { TerrainMaps } from './layer-maps';
import type { TerrainVariation, TerrainWetness } from './maps-material';
import { patchDefaults, wetDefaults } from './maps-material';
import type { TerrainLayer } from './material';
import { NOISE_CELLS, PATCH_TEXELS, patchTexels } from './patch-noise';
import type { SplatFunction } from './splat';

/**
 * The ground as `groundPicture` of `@null3d/engine/ground` takes it. `terrain.ground()` gives it.
 *
 * @category api/terrain
 */
export interface TerrainGround {
	/** The width and depth of the ground, in meters. */
	readonly size: number;
	/** The samples along each side of the ground's height field. */
	readonly resolution: number;
	/** The height of the ground at a point, in meters. */
	readonly height: (x: number, z: number) => number;
	/** The weight of each layer at a point, written into `out`. */
	readonly weights: SplatFunction;
	/**
	 * What the ground's color and its patches multiply the maps by at a point, written into `out`: a
	 * linear red, green and blue, and the factor of the roughness, which water lowers.
	 */
	readonly tint: (x: number, z: number, out: number[]) => void;
	/** How much water darkens the ground at a point, from 0 to 1. Dry ground has none. */
	readonly wetness?: (x: number, z: number) => number;
	/** The layers' packed maps. */
	readonly maps: TerrainMaps;
	/** The ground's layers, which say how they read the maps. */
	readonly layers: readonly TerrainLayer[];
}

/** What `terrainGround` reads. */
export interface TerrainGroundOptions {
	readonly field: Heightfield;
	readonly maps: TerrainMaps;
	readonly layers: readonly TerrainLayer[];
	readonly splat: SplatFunction;
	readonly variation: TerrainVariation | undefined;
	readonly wetness: TerrainWetness | undefined;
	/** The color that multiplies the whole ground. */
	readonly color: readonly number[];
}

/** One bilinear read of a channel of the patches' noise, from 0 to 1. The noise repeats. */
function noiseAt(texels: Uint8Array, u: number, v: number, channel: number): number {
	const x = u * PATCH_TEXELS - 0.5;
	const y = v * PATCH_TEXELS - 0.5;
	const column = Math.floor(x);
	const row = Math.floor(y);
	const wrap = (value: number) => ((value % PATCH_TEXELS) + PATCH_TEXELS) % PATCH_TEXELS;
	const at = (c: number, r: number) =>
		texels[(wrap(r) * PATCH_TEXELS + wrap(c)) * 4 + channel] as number;
	const across = x - column;
	const top = at(column, row) * (1 - across) + at(column + 1, row) * across;
	const bottom = at(column, row + 1) * (1 - across) + at(column + 1, row + 1) * across;
	return (top + (bottom - top) * (y - row)) / 255;
}

/** The ground's own values, as objects that blend into it read them. */
export function terrainGround(options: TerrainGroundOptions): TerrainGround {
	const { field, maps, layers, splat, variation, wetness, color } = options;
	const height = (x: number, z: number) => field.heightAt(x, z);
	const patches = variation && { ...patchDefaults(variation), texels: patchTexels(1) };
	const wet = wetness && wetDefaults(wetness);
	const weights = [0, 0, 0, 0];
	let weighedX = Number.NaN;
	let weighedZ = Number.NaN;
	/** Fills the weights and the patches for a place. A picture asks for one place several times. */
	const weigh = (x: number, z: number) => {
		if (x === weighedX && z === weighedZ) return;
		weights.fill(0);
		splat(x, z, weights);
		weighedX = x;
		weighedZ = z;
		if (!patches) return;
		// The two reads of the noise that the ground's shader mixes.
		const y = height(x, z);
		const spread = 1 / (patches.scale * NOISE_CELLS);
		const u = (x + y * 0.61) * spread;
		const v = (z - y * 0.47) * spread;
		const read = (channel: number) =>
			(noiseAt(patches.texels, u, v, channel) * 0.64 +
				noiseAt(patches.texels, u * 2.13 - v * 1.71, u * 1.71 + v * 2.13, channel) * 0.36) *
				2 -
			1;
		hue = read(0);
		bright = read(1);
	};
	/** How much of a place water covers, from 0 to 1. */
	const covered = (x: number, z: number, wet: ReturnType<typeof wetDefaults>): number => {
		weigh(x, z);
		const share = Math.min(Math.max(wet.at?.(x, z) ?? 0, 0), 1);
		if (wet.height === undefined) return share;
		const above = (height(x, z) - wet.height) / wet.band;
		const edge = Math.min(Math.max(above * (1 + bright * 0.6), 0), 1);
		return Math.max(share, 1 - edge * edge * (3 - 2 * edge));
	};
	/** The patches' hue and brightness at the place that `weigh` last read, from -1 to 1. */
	let hue = 0;
	let bright = 0;
	/** A layer's figure, averaged by the weights at the place. */
	const mean = (read: (layer: TerrainLayer) => number): number => {
		let sum = 0;
		let total = 0;
		for (let k = 0; k < layers.length; k++) {
			const weight = weights[k] as number;
			if (weight <= 0) continue;
			sum += weight * read(layers[k] as TerrainLayer);
			total += weight;
		}
		return total > 0 ? sum / total : 0;
	};
	return {
		size: field.size,
		resolution: field.resolution,
		height,
		weights(x, z, out) {
			weigh(x, z);
			for (let k = 0; k < 4; k++) out[k] = weights[k] as number;
		},
		maps,
		layers,
		tint(x, z, out) {
			for (let k = 0; k < 3; k++) out[k] = color[k] as number;
			if (patches) {
				weigh(x, z);
				const vary = mean((layer) => layer.variation ?? 1);
				const light = (1 + patches.brightness) ** (bright * vary);
				for (let k = 0; k < 3; k++)
					out[k] = (out[k] as number) * (patches.tint[k] as number) ** (hue * vary) * light;
			}
			if (wet) out[3] = 1 + (wet.roughness - 1) * covered(x, z, wet);
		},
		...(wet && {
			// Water darkens a layer by how porous it is.
			wetness: (x: number, z: number) => covered(x, z, wet) * mean((layer) => layer.porosity ?? 1),
		}),
	};
}
