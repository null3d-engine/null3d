// The pixel probe: what the light map and the light around a point give the pixel that a frame
// drew, and the pixel itself. Development builds only. The frame's lit channels give the weight,
// the environment's share and the shading normal back from the GPU; the sketch thread samples the
// light map's payloads with the shared statistics module, and the scene gives the material, the
// environment and the reflection probe at the point.

import { directionWeight, sampleDirection, sampleRadiance } from '@null3d/baked-light/stats';
import {
	DEBUG_VIEW_ENVIRONMENT_SHARE,
	DEBUG_VIEW_LIGHT_MAP_WEIGHT,
	DEBUG_VIEW_SHADING_NORMAL,
	FLAG_VISIBLE,
	LAYERS_DEFAULT,
	SHADING_LIT,
} from '../generated/core';
import type { Vec2Like } from '../math/types';
import type { LightMapData } from '../scene/baked-light';
import type { QueryTarget } from '../scene/queries';
import type { Material } from '../scene/resources';
import type { Object3D, Scene } from '../scene/scene';
import type { PixelProbe, PixelProbeEnvironment, PixelProbeMap, PixelProbeVerdict } from './debug';

/** The channel code that the lit channel's shader reads from the frame's clock. */
export const CHANNEL_WEIGHT = DEBUG_VIEW_LIGHT_MAP_WEIGHT;
export const CHANNEL_ENVIRONMENT = DEBUG_VIEW_ENVIRONMENT_SHARE;
export const CHANNEL_SHADING_NORMAL = DEBUG_VIEW_SHADING_NORMAL;

/** A frame pixel as RGBA bytes. */
export type ProbePixelBytes = [number, number, number, number];

/** How the probe reads a pixel of the frame, and a channel's frame, from the page. */
export interface ProbeReader {
	/** The pixel of the frame as the view stands now, before the probe changes it. */
	final(): Promise<ProbePixelBytes>;
	/** The pixel of a frame the lit channel `code` drew. */
	channel(code: number): Promise<ProbePixelBytes>;
}

/** The sRGB byte whose linear decode is the least radiance that a bake draws as light. */
const BLACK_SRGB_BYTE = 8;

/** The least linear radiance that a texel can hold and still draw as light, at scale 1. */
const BLACK_RADIANCE = srgbToLinear(BLACK_SRGB_BYTE / 255);

/** The maps that a standard material fills a slot with: the row's slot, its option name and key. */
const MAP_SLOTS: readonly (readonly [number, string, keyof MaterialMaps])[] = [
	[0, 'map', 'map'],
	[1, 'metalnessRoughnessMap', 'metalnessRoughnessMap'],
	[2, 'normalMap', 'normalMap'],
	[2, 'bumpMap', 'bumpMap'],
	[2, 'displacementMap', 'displacementMap'],
	[3, 'aoMap', 'aoMap'],
	[4, 'emissiveMap', 'emissiveMap'],
	[5, 'lightMap', 'lightMap'],
	[6, 'specularIntensityMap', 'specularIntensityMap'],
	[7, 'specularColorMap', 'specularColorMap'],
];

/** The texture maps of a standard material, which its map state holds while it lives. */
interface MaterialMaps {
	readonly map?: import('../scene/textures').Texture;
	readonly metalnessRoughnessMap?: import('../scene/textures').Texture;
	readonly normalMap?: import('../scene/textures').Texture;
	readonly bumpMap?: import('../scene/textures').Texture;
	readonly displacementMap?: import('../scene/textures').Texture;
	readonly aoMap?: import('../scene/textures').Texture;
	readonly emissiveMap?: import('../scene/textures').Texture;
	readonly lightMap?: import('../scene/textures').Texture;
	readonly specularIntensityMap?: import('../scene/textures').Texture;
	readonly specularColorMap?: import('../scene/textures').Texture;
}

/** A color as the sRGB transfer turns it linear. */
function srgbToLinear(value: number): number {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** A read pixel byte as a share of its channel's full value. */
const share = (byte: number) => byte / 255;

/** True for the dark blue that a debug view draws where it has nothing to show. */
function isMarked(pixel: readonly number[]): boolean {
	return (
		Math.abs((pixel[0] as number) - 13) <= 4 &&
		Math.abs((pixel[1] as number) - 25) <= 4 &&
		Math.abs((pixel[2] as number) - 102) <= 4
	);
}

/** The dot product of two three-number vectors. */
function dot(a: readonly number[], b: readonly number[]): number {
	return (
		(a[0] as number) * (b[0] as number) +
		(a[1] as number) * (b[1] as number) +
		(a[2] as number) * (b[2] as number)
	);
}

/** The material that a probe target draws with, or undefined. */
function materialOf(target: QueryTarget): Material | undefined {
	const mesh = target as { material?: Material };
	if (mesh.material !== undefined) return mesh.material;
	const batch = target as { uses?: { materials?: readonly Material[] } };
	return batch.uses?.materials?.[0];
}

/** The description of the object or batch that a probe target names, for the answer's JSON. */
function describeTarget(target: QueryTarget): string {
	const describe = (target as { describe?: () => string }).describe;
	return typeof describe === 'function' ? describe.call(target) : 'a batch';
}

/** The maps that a material draws, by slot, in the order of the standard material's slots. */
function mapsOf(material: Material): PixelProbeMap[] {
	const options = material.mapState?.options as MaterialMaps | undefined;
	if (options === undefined) return [];
	const maps: PixelProbeMap[] = [];
	for (const [slot, map, key] of MAP_SLOTS) {
		const texture = options[key];
		if (texture === undefined) continue;
		maps.push({
			slot,
			map,
			width: texture.width,
			height: texture.height,
			format: texture.format,
			uvSet: texture.uvSet,
		});
	}
	return maps;
}

/**
 * The rows of the inverse of an Euler rotation in the order X, Y, Z, as the engine builds the
 * environment map's rotation: the matrix that turns a world direction into the map's direction.
 */
function inverseRotation([x, y, z]: readonly [number, number, number]): number[][] {
	const [sx, cx] = [Math.sin(x), Math.cos(x)];
	const [sy, cy] = [Math.sin(y), Math.cos(y)];
	const [sz, cz] = [Math.sin(z), Math.cos(z)];
	return [
		[cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz],
		[-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz],
		[sy, -sx * cy, cx * cy],
	];
}

/** The environment's irradiance at a unit normal, from its nine spherical harmonics coefficients. */
function irradianceOf(
	sh: ArrayLike<number>,
	rotation: readonly [number, number, number],
	normal: readonly number[],
	intensity: number,
): [number, number, number] {
	const rows = inverseRotation(rotation);
	const x = dot(rows[0] as number[], normal);
	const y = dot(rows[1] as number[], normal);
	const z = dot(rows[2] as number[], normal);
	const out: [number, number, number] = [0, 0, 0];
	const terms = [
		0.886227,
		2 * 0.511664 * y,
		2 * 0.511664 * z,
		2 * 0.511664 * x,
		2 * 0.429043 * x * y,
		2 * 0.429043 * y * z,
		0.743125 * z * z - 0.247708,
		2 * 0.429043 * x * z,
		0.429043 * (x * x - y * y),
	];
	for (let k = 0; k < 9; k++) {
		const term = terms[k] as number;
		for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + (sh[k * 3 + c] as number) * term;
	}
	for (let c = 0; c < 3; c++) out[c] = (out[c] as number) * intensity;
	return out;
}

/** The light around a probed point, and whether it reaches a metal's reflection. */
function environmentOf(
	scene: Scene,
	material: Material,
	values: Readonly<Record<string, unknown>>,
	point: readonly number[],
	meshNormal: readonly number[] | null,
): { state: PixelProbeEnvironment; surrounding: boolean } {
	const environment = scene.probeEnvironment();
	const probe = scene.probeReflectionProbeAt(point);
	const materialIntensity = typeof values.envIntensity === 'number' ? values.envIntensity : 1;
	const environmentDiffuse = material.environmentDiffuse;
	const probeReflections = material.probeReflections;
	const present = environment.environment;
	const state: PixelProbeEnvironment = {
		intensity: present ? environment.intensity : 0,
		materialIntensity,
		environmentDiffuse,
		probeReflections,
		probe: probe?.slot ?? null,
		irradiance:
			present && meshNormal
				? irradianceOf(present.sh, environment.rotation, meshNormal, environment.intensity)
				: null,
	};
	// The environment and the probes take the material's strength, and a probe reaches a surface
	// only while `probeReflections` keeps it.
	const surrounding =
		materialIntensity > 0 &&
		((present !== null && environment.intensity > 0) ||
			(probe !== null && probeReflections && probe.intensity > 0));
	return { state, surrounding };
}

/** The material's metalness, as the inspector recorded it, or 0. */
function metalnessOf(values: Readonly<Record<string, unknown>>): number {
	const value = values.metalness;
	return typeof value === 'number' ? value : 0;
}

/** True when the material gives off light: an emissive color that is not black. */
function emitsLight(values: Readonly<Record<string, unknown>>): boolean {
	const emissive = values.emissive;
	if (typeof emissive !== 'string') return false;
	const intensity = values.emissiveIntensity;
	return emissive !== '#000000' && (typeof intensity === 'number' ? intensity : 1) > 0;
}

/** True when a light is visible with its parents and shares a layer with the camera. */
function lightsTheCamera(scene: Scene, object: Object3D): boolean {
	const layers = scene.activeCamera?.layers ?? LAYERS_DEFAULT;
	if ((object.layerMask & layers) === 0) return false;
	// A hidden parent hides its children in the core's world, through the inherited radius.
	for (let node: Object3D | null = object; node !== null; node = node.getParent())
		if ((node.flags & FLAG_VISIBLE) === 0) return false;
	return true;
}

/** True when a light that the camera draws reaches the point. A light is the object with both arrays. */
function litByADirectLight(scene: Scene, point: readonly number[]): boolean {
	const at: [number, number, number] = [0, 0, 0];
	for (const object of scene.listObjects()) {
		if (!isLight(object) || object.destroyedFrame !== -1 || !lightsTheCamera(scene, object))
			continue;
		// A directional, ambient or hemisphere light has no range and reaches every surface.
		const light = object as { setRange?: unknown; rangeIn?: Float64Array };
		if (typeof light.setRange !== 'function') return true;
		object.getWorldPosition(at);
		const dx = (at[0] as number) - (point[0] as number);
		const dy = (at[1] as number) - (point[1] as number);
		const dz = (at[2] as number) - (point[2] as number);
		if (Math.sqrt(dx * dx + dy * dy + dz * dz) <= (light.rangeIn?.[0] ?? 0)) return true;
	}
	return false;
}

/** True for a light: the engine gives a light two typed arrays that no other object holds. */
function isLight(object: Object3D): boolean {
	const light = object as { linear?: unknown; unitScale?: unknown };
	return light.linear instanceof Float64Array && light.unitScale instanceof Float64Array;
}

/**
 * The features that the pair uses and the channels' builds leave out. Each one changes the frame's
 * light without changing the light that the channel drew, so the share is not of the frame's pixel
 * while the list is not empty. The area-light and grid checks are scene-level: an area light must
 * be visible, share a layer with the camera and reach the point, and the grid is named for a lit
 * pair that takes diffuse light, not for a metal or a layered pair.
 */
function limitsOf(
	scene: Scene,
	target: QueryTarget | null,
	material: Material | undefined,
	values: Readonly<Record<string, unknown>>,
	point: readonly number[],
): string[] {
	if (target === null) return [];
	const limits: string[] = [];
	if (lightsAnArea(scene, point)) limits.push('an area light');
	if (values.clearcoat !== undefined && (values.clearcoat as number) > 0) limits.push('a coat');
	const sheen = values.sheenColor;
	if (typeof sheen === 'string' && sheen !== '#000000') limits.push('a sheen');
	if (values.vertexColors === true) limits.push('vertex colours');
	if (passesThrough(values.transmission) || passesThrough(values.diffuseTransmission))
		limits.push('light through the surface');
	if (values.blending === 'weighted') limits.push('weighted blending');
	if (hasRowValues(target)) limits.push('row values');
	if (values.alphaMode === 'mask' || values.alphaMode === 'hash') limits.push('an alpha test');
	if (scene.probeGridOn && takesTheGrid(material, values)) limits.push('a light probe grid');
	return limits;
}

/** True when a visible area light that the camera draws reaches the point. */
function lightsAnArea(scene: Scene, point: readonly number[]): boolean {
	const at: [number, number, number] = [0, 0, 0];
	for (const object of scene.listObjects()) {
		if (!isLight(object) || object.destroyedFrame !== -1) continue;
		const light = object as {
			setSize?: unknown;
			intensityIn?: Float64Array;
			unitScale?: Float64Array;
			rangeIn?: Float64Array;
		};
		if (typeof light.setSize !== 'function' || !lightsTheCamera(scene, object)) continue;
		const intensity = (light.intensityIn?.[0] ?? 0) * (light.unitScale?.[0] ?? 1);
		if (!(intensity > 0)) continue;
		object.getWorldPosition(at);
		const dx = (at[0] as number) - (point[0] as number);
		const dy = (at[1] as number) - (point[1] as number);
		const dz = (at[2] as number) - (point[2] as number);
		if (Math.sqrt(dx * dx + dy * dy + dz * dz) <= (light.rangeIn?.[0] ?? 0)) return true;
	}
	return false;
}

/** True when the pair draws the grid's irradiance: a lit surface that takes diffuse light. */
function takesTheGrid(
	material: Material | undefined,
	values: Readonly<Record<string, unknown>>,
): boolean {
	if (material?.shading !== SHADING_LIT || metalnessOf(values) >= 1) return false;
	if (values.clearcoat !== undefined && (values.clearcoat as number) > 0) return false;
	const sheen = values.sheenColor;
	return typeof sheen !== 'string' || sheen === '#000000';
}

/** True when a light share lets light through the surface. */
function passesThrough(value: unknown): boolean {
	return typeof value === 'number' && value > 0;
}

/** True when a batch target draws rows with values of their own. */
function hasRowValues(target: QueryTarget): boolean {
	const rows = (target as { values?: unknown }).values;
	return rows !== null && typeof rows === 'object';
}

/** The pixel probe's answer for a point, from the pick and the frames that the reader read. */
export async function probePixel(
	scene: Scene,
	x: number,
	y: number,
	reader: ProbeReader,
): Promise<PixelProbe> {
	// The frame as it stands first, so the answer shows the pixel that the view draws before the
	// probe changes it.
	const pixel = await reader.final();
	const pick = await scene.pick(x, y);
	const hit = scene.probeRayHit(x, y);
	const target = pick?.object ?? hit?.object ?? null;
	const material = target ? materialOf(target) : undefined;
	const maps = material ? mapsOf(material) : [];
	const lightMapTexture = material?.mapState?.options.lightMap;
	const lightMap = lightMapTexture?.lightMapData as LightMapData | undefined;
	// A map's direction payload weights the surface only where the material draws it.
	const drawsDirection = material?.mapState?.options.lightMapDirection !== undefined;
	// The light map reads the second texture coordinates, or falls back to the first on a mesh
	// without them, as the shader's row says.
	const second = lightMapTexture?.uvSet === 1;
	const hasSet = second ? hit?.hasUv1 === true : hit?.hasUv === true;
	const usingSecond = second && hit?.hasUv1 === true;
	const firstUv = hit?.uv;
	const secondUv = hit?.uv1;
	const uv = usingSecond ? secondUv : firstUv;
	const meshNormal = hit?.meshNormal
		? ([hit.meshNormal[0], hit.meshNormal[1], hit.meshNormal[2]] as [number, number, number])
		: null;
	const point: [number, number, number] = hit
		? [hit.point[0] as number, hit.point[1] as number, hit.point[2] as number]
		: [0, 0, 0];
	const values = material?.values() ?? {};
	const environment = material
		? environmentOf(scene, material, values, point, meshNormal)
		: {
				state: {
					intensity: 0,
					materialIntensity: 0,
					environmentDiffuse: true,
					probeReflections: true,
					probe: null,
					irradiance: null,
				},
				surrounding: false,
			};
	// The light map's payloads, sampled where the material reads them through the map's own
	// transform and the bake's scale and offset.
	let radiance: [number, number, number] | null = null;
	let leastRadiance: number | null = null;
	let flooredRadiance: [number, number, number] | null = null;
	let direction: [number, number, number] | null = null;
	let guardedDirection: [number, number, number] | null = null;
	if (lightMap && uv && lightMap.radiance && lightMap.encoding) {
		const at = lightMapCoordinate(material, values, uv);
		const out: [number, number, number] = [0, 0, 0];
		sampleRadiance(
			out,
			{
				bytes: lightMap.radiance,
				width: lightMap.width,
				height: lightMap.height,
				encoding: lightMap.encoding,
				scale: lightMap.scale,
			},
			at[0],
			at[1],
		);
		radiance = [out[0], out[1], out[2]];
		// The shader lifts each channel to the material's least radiance, which counts in the map's
		// decoded light. Zero leaves the texel as it is, so a half-float map keeps its dark values. An
		// rgb8 file at scale 0 has a bake scale of 0: it draws no light, so the row holds no floor.
		leastRadiance =
			material && material.bakeScale > 0 ? (material.lightMapMinRadiance[0] as number) : 0;
		flooredRadiance =
			leastRadiance > 0
				? [
						Math.max(radiance[0], leastRadiance),
						Math.max(radiance[1], leastRadiance),
						Math.max(radiance[2], leastRadiance),
					]
				: [radiance[0], radiance[1], radiance[2]];
		if (lightMap.direction && drawsDirection) {
			const [directionWidth, directionHeight] = directionLevelSize(lightMap);
			const sampled: [number, number, number] = [0, 0, 0];
			sampleDirection(
				sampled,
				{
					bytes: lightMap.direction,
					width: directionWidth,
					height: directionHeight,
				},
				at[0],
				at[1],
				lightMap.encoding,
			);
			direction = sampled;
			if (meshNormal) {
				const guarded: [number, number, number] = [0, 0, 0];
				// The guard turns the stored direction with the mesh's normal alone, which the
				// weight's shading factor does not change.
				directionWeight(guarded, sampled, meshNormal, meshNormal);
				guardedDirection = guarded;
			}
		}
	}
	// The frame's lit channels: the weight, the environment's share and the shading normal. Each
	// is a display value, which the view writes as a share of its channel's full value. The view
	// draws dark blue where it has nothing to show, so the probe reports no value there.
	const weightPixel = await reader.channel(CHANNEL_WEIGHT);
	const sharePixel = await reader.channel(CHANNEL_ENVIRONMENT);
	const normalPixel = await reader.channel(CHANNEL_SHADING_NORMAL);
	const weight = isMarked(weightPixel) ? null : share(weightPixel[0]) * 2;
	const environmentShare = isMarked(sharePixel) ? null : share(sharePixel[0]);
	const limits = limitsOf(scene, target, material, values, point);
	const shadingNormal: [number, number, number] | null = isMarked(normalPixel)
		? null
		: [share(normalPixel[0]) * 2 - 1, share(normalPixel[1]) * 2 - 1, share(normalPixel[2]) * 2 - 1];
	const verdict = verdictOf({
		radiance,
		flooredRadiance,
		direction,
		meshNormal,
		metalness: metalnessOf(values),
		surroundingEnvironment: environment.surrounding,
		lightMapTexture,
		hasSet,
		material,
		scene,
		target,
		point,
		emits: emitsLight(values),
	});
	return {
		object: target ? describeTarget(target) : null,
		instance: pick?.instance ?? hit?.instance ?? -1,
		triangle: hit?.triangle ?? -1,
		point,
		uv: uv ? [uv[0] as number, uv[1] as number] : null,
		radiance,
		leastRadiance,
		flooredRadiance,
		direction,
		meshNormal,
		shadingNormal,
		guardedDirection,
		weight,
		environmentShare,
		limits,
		environment: environment.state,
		maps,
		pixel,
		verdict,
	};
}

/** The first cause that the probe finds for a dark surface, in the plan's order. */
function verdictOf(input: {
	radiance: [number, number, number] | null;
	flooredRadiance: [number, number, number] | null;
	direction: [number, number, number] | null;
	meshNormal: [number, number, number] | null;
	metalness: number;
	surroundingEnvironment: boolean;
	lightMapTexture: { uvSet: 0 | 1 } | undefined;
	hasSet: boolean;
	material: Material | undefined;
	scene: Scene;
	target: QueryTarget | null;
	point: readonly number[];
	emits: boolean;
}): PixelProbeVerdict {
	const { radiance, flooredRadiance, direction, meshNormal, material, target } = input;
	// The frame reads the floored radiance, so a texel that the material lifts is not the cause of a
	// dark pixel even when the file stores it below the black threshold.
	const drawn = flooredRadiance ?? radiance;
	if (drawn && Math.max(...drawn) < BLACK_RADIANCE) return 'near-black radiance';
	if (direction && meshNormal && dot(direction, meshNormal) < 0)
		return 'direction opposes the normal';
	if (input.metalness > 0 && !input.surroundingEnvironment) return 'metal with no environment';
	if (input.lightMapTexture?.uvSet === 1 && !input.hasSet) return 'mesh lacks the light map UV set';
	if (
		material &&
		target &&
		!hasALightPath({
			material,
			scene: input.scene,
			point: input.point,
			surroundingEnvironment: input.surroundingEnvironment,
			lightMapTexture: input.lightMapTexture,
			hasSet: input.hasSet,
			emits: input.emits,
			metalness: input.metalness,
		})
	)
		return 'no light regime';
	return null;
}

/** True when the material and the scene give the surface a path to light. */
function hasALightPath(input: {
	material: Material;
	scene: Scene;
	point: readonly number[];
	surroundingEnvironment: boolean;
	lightMapTexture: { uvSet: 0 | 1 } | undefined;
	hasSet: boolean;
	emits: boolean;
	metalness: number;
}): boolean {
	const { material, scene, metalness } = input;
	if (material.shading !== SHADING_LIT) return true;
	if (input.emits) return true;
	// A light map lights a diffuse surface: a metal takes none of it.
	if (input.lightMapTexture && input.hasSet && metalness < 1) return true;
	if (input.surroundingEnvironment) return true;
	if (scene.probeGridOn) return true;
	return litByADirectLight(scene, input.point);
}

/** The direction level's texels across and down. */
function directionLevelSize(lightMap: LightMapData): [number, number] {
	return [
		Math.max(1, Math.floor(lightMap.width / 2)),
		Math.max(1, Math.floor(lightMap.height / 2)),
	];
}

/**
 * The light map's texture coordinates at a hit, as the lit shader reads them: the material's own
 * transform for its light map, then the map's own repeat and offset from `lightMapRepeat` and
 * `lightMapOffset`, with the defaults that the material leaves out.
 */
function lightMapCoordinate(
	material: Material | undefined,
	values: Readonly<Record<string, unknown>>,
	uv: Vec2Like,
): [number, number] {
	const transform = material?.mapState?.transformOf('lightMap') as
		| { offset?: readonly [number, number]; repeat?: readonly [number, number]; rotation?: number }
		| undefined;
	const offset = transform?.offset ?? [0, 0];
	const repeat = transform?.repeat ?? [1, 1];
	const rotation = transform?.rotation ?? 0;
	const c = Math.cos(rotation);
	const s = Math.sin(rotation);
	const u = uv[0] as number;
	const v = uv[1] as number;
	const placedU =
		u * ((repeat[0] as number) * c) + v * ((repeat[0] as number) * s) + (offset[0] as number);
	const placedV =
		u * (-(repeat[1] as number) * s) + v * ((repeat[1] as number) * c) + (offset[1] as number);
	const lightMapRepeat = values.lightMapRepeat as readonly [number, number] | undefined;
	const lightMapOffset = values.lightMapOffset as readonly [number, number] | undefined;
	return [
		placedU * (lightMapRepeat?.[0] ?? 1) + (lightMapOffset?.[0] ?? 0),
		placedV * (lightMapRepeat?.[1] ?? 1) + (lightMapOffset?.[1] ?? 0),
	];
}
