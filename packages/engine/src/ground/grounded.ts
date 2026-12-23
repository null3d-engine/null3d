// The finished material of an object that grows out of the ground: the engine's standard lighting
// over the object's own maps, which give way to the ground's near its foot.
import type { ColorInput } from '../scene/color';
import type { Material, ShadowSide } from '../scene/resources';
import type { Texture } from '../scene/textures';
import type { SketchContext } from '../sketch/define-sketch';
import groundedShader from './grounded.wgsl';
import type { GroundLayer, GroundPicture } from './picture';

/**
 * What `groundedMaterial` needs: the ground, the object's own maps, and how far the ground climbs.
 *
 * @category api/ground
 */
export interface GroundedMaterialOptions {
	/** The picture of the ground, from `groundPicture`. */
	readonly ground: GroundPicture;
	/** The object's color map, in sRGB. The default is white. */
	readonly map?: Texture;
	/** The object's normal map. Leave it out when `surfaceMap` holds the normals. */
	readonly normalMap?: Texture;
	/**
	 * The object's normal, roughness and occlusion in one map, in linear color: the normal's x in red
	 * and its y in green, the roughness in blue and the occlusion in alpha. It takes the place of
	 * `normalMap`.
	 */
	readonly surfaceMap?: Texture;
	/** How strongly the object's normals tilt the light. The default is 1. */
	readonly normalScale?: number;
	/** How often the object's maps repeat over its texture coordinates. The default is 1. */
	readonly repeat?: number;
	/** The object's color, which multiplies its map. The default is white. */
	readonly color?: ColorInput;
	/** True multiplies the color by the mesh's vertex colors. The default is false. */
	readonly vertexColors?: boolean;
	/** The object's roughness, from 0 to 1, which multiplies its map. The default is 1. */
	readonly roughness?: number;
	/** How much the object acts like a metal, from 0 to 1. The default is 0. */
	readonly metalness?: number;
	/**
	 * Where the object's height comes from at each texel, which shapes the edge of the ground: its
	 * color map's brightness, the default, or that map's alpha channel.
	 */
	readonly heightFrom?: 'brightness' | 'alpha';
	/**
	 * How high the ground climbs the object, in meters. The edge is uneven, so it lies from half of
	 * this height to half as much again. The default is 0.18, which suits a stone of a meter.
	 */
	readonly height?: number;
	/** How soft the edge is, from 0.05 for a crisp one to 1. The default is 0.3. */
	readonly edge?: number;
	/**
	 * Which of the object's faces cast shadows. The default, `'both'`, keeps a bright line away from
	 * the foot under a lamp from behind. `'auto'` casts the faces that point away from the light, as
	 * other materials do.
	 */
	readonly shadowSide?: ShadowSide;
}

/** Which maps the material has, one to a bit, as the shader's constants name them. */
const GROUND_SURFACE = 1;
const OWN_NORMALS = 2;
const OWN_SURFACE = 4;
const HEIGHT_IN_ALPHA = 8;

const DEFAULT_TILE = 8;
const DEFAULT_HEIGHT = 0.18;
const DEFAULT_EDGE = 0.3;

/** Checks that a value lies in a range, and names it where it does not. */
function inRange(value: number, low: number, high: number, name: string): number {
	if (!(value >= low && value <= high))
		throw new Error(
			`groundedMaterial() got the ${name} ${value}, which is not a number from ${low} to ${high}.`,
		);
	return value;
}

/** One value for each of the four layers. A layer that the ground lacks has no weight, so any does. */
function perLayer(
	layers: readonly GroundLayer[],
	read: (layer: GroundLayer) => number,
): [number, number, number, number] {
	const at = (k: number) => read(layers[k] ?? {});
	return [at(0), at(1), at(2), at(3)];
}

/**
 * Makes a material for objects that stand on the ground. Near the ground they wear the ground's own
 * maps, folded up their sides, so the ground seems to climb them and no hard line shows. It works
 * for a moving object too, since it reads where each pixel is in the world. Any number of objects
 * and instance batches may share one material. It takes the six textures of a custom material, so
 * the object brings two at most.
 *
 * @category api/ground
 */
export function groundedMaterial(
	{ materials }: Pick<SketchContext, 'materials'>,
	options: GroundedMaterialOptions,
): Material {
	const { ground, map, normalMap, surfaceMap } = options;
	if (normalMap && surfaceMap)
		throw new Error(
			'groundedMaterial() got a normalMap and a surfaceMap, but it has room for one of them. A surfaceMap holds the normals too.',
		);
	// Plain JavaScript gets no word from the types, and the map would vanish in silence.
	if ('metalnessMap' in options)
		throw new Error(
			'groundedMaterial() got a metalnessMap, but it has no room for one. Give one `metalness` for the whole object.',
		);
	const { maps, layers } = ground;
	const own = normalMap ?? surfaceMap;
	const tile = (layer: GroundLayer) => {
		const meters = layer.tile ?? DEFAULT_TILE;
		if (!(meters > 0 && Number.isFinite(meters)))
			throw new Error(
				`groundedMaterial() got the layer tile ${meters}, which is not a number above 0.`,
			);
		return meters;
	};
	return materials.shader({
		wgsl: groundedShader,
		textures: {
			...ground.textures,
			groundColors: maps.color,
			...(maps.surface ? { groundSurfaces: maps.surface } : {}),
			...(map ? { ownColor: map } : {}),
			...(own ? { ownNormal: own } : {}),
		},
		uniforms: {
			...ground.uniforms,
			climb: inRange(options.height ?? DEFAULT_HEIGHT, 0.001, 100, 'height'),
			tiles: perLayer(layers, tile),
			layerRoughness: perLayer(layers, (layer) =>
				inRange(layer.roughness ?? 1, 0, 1, 'layer roughness'),
			),
			layerNormals: perLayer(layers, (layer) =>
				inRange(layer.normalStrength ?? 1, 0, 2, 'layer normalStrength'),
			),
			softness: inRange(options.edge ?? DEFAULT_EDGE, 0.05, 1, 'edge'),
			normalScale: options.normalScale ?? 1,
			repeats: options.repeat ?? 1,
			maps:
				(maps.surface ? GROUND_SURFACE : 0) +
				(own ? OWN_NORMALS : 0) +
				(surfaceMap ? OWN_SURFACE : 0) +
				(options.heightFrom === 'alpha' ? HEIGHT_IN_ALPHA : 0),
		},
		...(options.color === undefined ? {} : { color: options.color }),
		vertexColors: options.vertexColors ?? false,
		roughness: options.roughness ?? 1,
		metalness: options.metalness ?? 0,
		// The faces toward a light close the gap between the stored far faces and the ground.
		shadowSide: options.shadowSide ?? 'both',
	});
}
