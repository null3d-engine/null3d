// The ground's material with full material maps: the engine's standard material with a surface
// function that reads a color, a height, a normal, a roughness and an occlusion for each layer from
// two texture arrays. A ground with no maps draws with the plain splat material instead, and loads
// none of this shader.
import type { Material, QualityPreset, ShaderValues, SketchContext, Texture } from '@null3d/engine';
import type { TerrainMaps } from './layer-maps';
import type { TerrainLayer } from './material';
import { NOISE_CELLS } from './patch-noise';
import mapsShader from './terrain-maps.wgsl';

/**
 * Wide patches of another tint, brightness and roughness over the ground, so a hill never reads as
 * one flat color.
 *
 * @category api/terrain
 */
export interface TerrainVariation {
	/** The width of a patch in meters. The default is 45. */
	scale?: number;
	/**
	 * The linear color that multiplies the ground where the noise peaks. Where it dips, the ground is
	 * divided by it, so the mean color holds. The default is a dry, warm tint.
	 */
	tint?: readonly [number, number, number];
	/** How far the brightness moves between patches, from 0 to 1. The default is 0.35. */
	brightness?: number;
	/** How far the roughness moves between patches, from 0 to 1. The default is 0.12. */
	roughness?: number;
}

/**
 * Ground that water has soaked. It turns darker and smoother, and its color grows deeper. A place is
 * as wet as the wetter of `height` and `at` makes it.
 *
 * @category api/terrain
 */
export interface TerrainWetness {
	/** The height of the water's surface in meters. The ground at and below it is soaked. */
	height?: number;
	/** The meters above `height` over which the ground dries. The default is 1.5. */
	band?: number;
	/**
	 * How wet the ground is at a point, from 0 to 1. The terrain reads it once for each sample of the
	 * height field, when it is made.
	 */
	at?: (x: number, z: number) => number;
	/** The roughness of soaked ground, from 0 to 1. The default is 0.16. */
	roughness?: number;
}

/** What `mapsMaterial` needs. */
export interface MapsMaterialOptions {
	/** The layers, from one to four. The first is the splat map's red channel. */
	layers: readonly TerrainLayer[];
	/** The layers' packed maps. */
	maps: TerrainMaps;
	/** The weights of the layers, over the whole ground. */
	splat: Texture;
	/** The baked normals and the wetness of the place, or undefined where the ground has neither. */
	groundMap: Texture | undefined;
	/** The tiling noise of the patches and of the maps' shifts. */
	noise: Texture;
	/** The ground's width and depth in meters. */
	size: number;
	metalness?: number;
	/** True when the ground map holds normals that light the ground. */
	bakedNormals: boolean;
	/** True when steep faces map every layer from the sides. */
	steepFaces?: boolean;
	variation?: TerrainVariation;
	wetness?: TerrainWetness;
	/**
	 * True draws the ground with a coarser material for the lowest quality tier: each layer reads
	 * its color alone, with no hidden repeat, and the ground drops the variation patches and its
	 * relief, roughness and occlusion maps. The layer colors, their blend and their heights stay.
	 * The default is false.
	 */
	coarse?: boolean;
	/** The faces along each side of a block's grid. */
	quads: number;
}

type Four = [number, number, number, number];

/** The features of the ground, one to a bit, as the shader's constants name them. */
const BAKED_NORMALS = 1;
const STEEP_FACES = 2;
const SURFACES = 4;
const PATCHES = 8;
const WET_MAP = 16;
const WET_BAND = 32;
const COARSE = 256;

/** The reads that a quality preset saves, in the same bits. */
const NARROW_JOINS = 64;
const FEW_READS = 128;
const SAVINGS: Record<QualityPreset, number> = {
	low: NARROW_JOINS + FEW_READS,
	medium: NARROW_JOINS,
	high: 0,
	ultra: 0,
};

const DEFAULT_TILE = 8;
const DEFAULT_SCALE = 45;
const DEFAULT_TINT = [1.22, 1.08, 0.82] as const;
const DEFAULT_BRIGHTNESS = 0.35;
const DEFAULT_PATCH_ROUGHNESS = 0.12;
const DEFAULT_BAND = 1.5;
const DEFAULT_WET_ROUGHNESS = 0.16;

/** Checks that a value lies in a range, and names it where it does not. */
function inRange(value: number, low: number, high: number, name: string): number {
	if (!(value >= low && value <= high))
		throw new Error(
			`createTerrain() got the ${name} ${value}, which is not a number from ${low} to ${high}.`,
		);
	return value;
}

/** Checks that a value is a finite number above zero, and names it where it is not. */
function aboveZero(value: number, name: string): number {
	if (!(value > 0 && Number.isFinite(value)))
		throw new Error(`createTerrain() got the ${name} ${value}, which is not a number above 0.`);
	return value;
}

/** Three fractions as the three bytes of one whole number, which a uniform's float holds exactly. */
export function packBytes(a: number, b: number, c: number): number {
	return Math.round(a * 255) + Math.round(b * 255) * 256 + Math.round(c * 255) * 65536;
}

/** One value for each of the four layers, where a layer that the ground lacks reads zero. */
function perLayer(layers: readonly TerrainLayer[], read: (layer: TerrainLayer) => number): Four {
	const at = (k: number) => {
		const layer = layers[k];
		return layer ? read(layer) : 0;
	};
	return [at(0), at(1), at(2), at(3)];
}

/**
 * How a layer reads its maps, as one byte: whether it hides the repeat, and how many times wider its
 * far tile is, in quarters. A layer without a far tile holds zero quarters. A coarse material hides
 * no repeat, so every layer reads its tile once.
 */
function readsByte(layer: TerrainLayer, coarse: boolean): number {
	const tile = layer.tile ?? DEFAULT_TILE;
	const wider =
		layer.farTile === undefined
			? 0
			: Math.round(inRange(layer.farTile / tile, 1.25, 31, 'layer farTile over its tile') * 4);
	return (!coarse && (layer.hideRepeat ?? true) ? 128 : 0) + wider;
}

/** A ground's patches with every value set and checked. */
export function patchDefaults(variation: TerrainVariation): Required<TerrainVariation> {
	const tint = variation.tint ?? DEFAULT_TINT;
	return {
		scale: aboveZero(variation.scale ?? DEFAULT_SCALE, 'variation.scale'),
		tint: [
			aboveZero(tint[0], 'variation.tint'),
			aboveZero(tint[1], 'variation.tint'),
			aboveZero(tint[2], 'variation.tint'),
		],
		brightness: inRange(variation.brightness ?? DEFAULT_BRIGHTNESS, 0, 1, 'variation.brightness'),
		roughness: inRange(variation.roughness ?? DEFAULT_PATCH_ROUGHNESS, 0, 1, 'variation.roughness'),
	};
}

/** A ground's wetness with its band and its roughness set and checked. */
export function wetDefaults(
	wetness: TerrainWetness,
): TerrainWetness & { readonly band: number; readonly roughness: number } {
	return {
		...wetness,
		band: aboveZero(wetness.band ?? DEFAULT_BAND, 'wetness.band'),
		roughness: inRange(wetness.roughness ?? DEFAULT_WET_ROUGHNESS, 0, 1, 'wetness.roughness'),
	};
}

/** The uniforms of the patches, which draw nothing without a variation. */
function patchUniforms(variation: TerrainVariation | undefined): {
	patchTint: Four;
	patchScale: [number, number];
} {
	const { scale, tint, brightness, roughness } = patchDefaults(variation ?? {});
	const log = (channel: 0 | 1 | 2) => Math.log2(tint[channel]);
	return {
		patchTint: [log(0), log(1), log(2), Math.log2(1 + brightness)],
		patchScale: [1 / (scale * NOISE_CELLS), roughness],
	};
}

/** The material of a ground with full maps, and what keeps it to the quality preset. */
export interface MapsGround {
	readonly material: Material<ShaderValues<typeof mapsShader>>;
	/** Sets the reads that a quality preset saves. A preset that holds still writes nothing. */
	follow(preset: QualityPreset): void;
}

/**
 * Makes the ground's material from packed maps. Every block of the terrain shares it, so the ground
 * draws with one pipeline. A preset's savings are a value of the material, so a change of preset
 * needs no other pipeline either.
 */
export function mapsMaterial(
	ctx: Pick<SketchContext, 'materials' | 'quality'>,
	options: MapsMaterialOptions,
): MapsGround {
	const { layers, maps, wetness } = options;
	if (layers.length < 1 || layers.length > 4)
		throw new Error(
			`a terrain got ${layers.length} layers, but it takes one to four. The splat map has four channels.`,
		);
	if (maps.color.depth < layers.length)
		throw new Error(
			`createTerrain() got ${layers.length} layers, but its maps hold ${maps.color.depth}. Pack one layer of maps for each layer of the ground.`,
		);
	if (maps.surface && maps.surface.depth < layers.length)
		throw new Error(
			`createTerrain() got ${layers.length} layers, but its surface maps hold ${maps.surface.depth}. Pack one layer of maps for each layer of the ground.`,
		);
	if (wetness && wetness.height === undefined && !wetness.at)
		throw new Error(
			"createTerrain() got a wetness with no `height` and no `at`. Give the water's height, or a function that says how wet a place is.",
		);
	if (wetness?.height !== undefined && !Number.isFinite(wetness.height))
		throw new Error(
			`createTerrain() got the wetness.height ${wetness.height}, which is not a finite number.`,
		);
	const { band, roughness: wetRoughness } = wetDefaults(wetness ?? {});
	const coarse = options.coarse === true;
	// A coarse material reads no surface maps and draws no variation patches, and saves every read
	// that a preset can save.
	const surfaces = maps.surface !== undefined && !coarse;
	const features =
		(options.bakedNormals ? BAKED_NORMALS : 0) +
		(options.steepFaces ? STEEP_FACES : 0) +
		(surfaces ? SURFACES : 0) +
		(options.variation && !coarse ? PATCHES : 0) +
		(wetness?.at ? WET_MAP : 0) +
		(wetness?.height !== undefined ? WET_BAND : 0) +
		(coarse ? COARSE : 0);
	const savings = (preset: QualityPreset): number =>
		coarse ? SAVINGS[preset] | FEW_READS | NARROW_JOINS : SAVINGS[preset];
	let running = ctx.quality.preset;
	const held: { ground: Four } = {
		ground: [options.size, options.metalness ?? 0, features + savings(running), wetRoughness],
	};
	const material = ctx.materials.shader({
		wgsl: mapsShader,
		textures: {
			splatMap: options.splat,
			layerColors: maps.color,
			...(surfaces ? { layerSurfaces: maps.surface as Texture } : {}),
			...(options.groundMap ? { groundMap: options.groundMap } : {}),
			patchNoise: options.noise,
		},
		uniforms: {
			tiles: perLayer(layers, (layer) => aboveZero(layer.tile ?? DEFAULT_TILE, 'layer tile')),
			layerBlend: perLayer(layers, (layer) =>
				packBytes(
					inRange(layer.contrast ?? 1, 0, 1, 'layer contrast'),
					inRange(layer.roughness ?? 1, 0, 1, 'layer roughness'),
					inRange(layer.normalStrength ?? 1, 0, 2, 'layer normalStrength') / 2,
				),
			),
			layerLook: perLayer(layers, (layer) =>
				packBytes(
					inRange(layer.variation ?? 1, 0, 1, 'layer variation'),
					inRange(layer.porosity ?? 1, 0, 1, 'layer porosity'),
					readsByte(layer, coarse) / 255,
				),
			),
			ground: [...held.ground],
			...patchUniforms(options.variation),
			selection: [0, options.quads],
			water: [wetness?.height ?? 0, 1 / band],
		},
		roughness: 1,
		// Both faces cast, so the sun does not shine through the ground from above or under a hill.
		doubleSided: true,
		shadowSide: 'both',
	});
	return {
		material,
		follow(preset) {
			if (preset === running) return;
			running = preset;
			held.ground[2] = features + savings(preset);
			material.set(held);
		},
	};
}
