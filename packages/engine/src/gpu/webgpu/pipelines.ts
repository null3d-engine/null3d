// Standard bind group layouts and the render pipeline templates. Every render pipeline shares the
// layouts of its template's groups, so switching pipelines never forces a rebind of the per-frame
// group. The engine defines its own layouts and templates, from the shaders that the device loaded,
// and a page can add more, as the texture test page does. Only development builds define the
// templates of the debug lines and the debug views, so release builds hold none of their code.

import {
	FORMAT_R32_FLOAT,
	FORMAT_RGBA8_UNORM,
	LAYOUT_ACCUMULATE,
	LAYOUT_AO,
	LAYOUT_AO_DEPTH,
	LAYOUT_AO_DEPTH_MS,
	LAYOUT_ATMOSPHERE,
	LAYOUT_BACKGROUND,
	LAYOUT_BACKGROUND_LAYER,
	LAYOUT_BLOOM,
	LAYOUT_BOUNCE,
	LAYOUT_CAPSULE,
	LAYOUT_CLOUD_HISTORY,
	LAYOUT_CLOUDS,
	LAYOUT_CLOUDS_ATMOSPHERE,
	LAYOUT_CLUSTER_CULL,
	LAYOUT_COMPUTE_HISTORY_R32_FLOAT,
	LAYOUT_COMPUTE_HISTORY_RGBA8_UNORM,
	LAYOUT_COMPUTE_HISTORY_RGBA16_FLOAT,
	LAYOUT_COMPUTE_INSTANCE_BUFFERS,
	LAYOUT_COMPUTE_R32_FLOAT,
	LAYOUT_COMPUTE_RGBA8_UNORM,
	LAYOUT_COMPUTE_RGBA16_FLOAT,
	LAYOUT_CULL,
	LAYOUT_DECAL_DEPTH,
	LAYOUT_DECAL_DEPTH_MS,
	LAYOUT_DECAL_FRAME,
	LAYOUT_DEPTH,
	LAYOUT_DEPTH_PYRAMID,
	LAYOUT_DOF_COMPOSITE,
	LAYOUT_DOF_COMPOSITE_MS,
	LAYOUT_EFFECT,
	LAYOUT_EFFECT_BLOOM,
	LAYOUT_EFFECT_BLOOM_DEPTH_MS,
	LAYOUT_EFFECT_DEPTH_MS,
	LAYOUT_EXPOSURE,
	LAYOUT_FEATURE_ROWS,
	LAYOUT_FINAL,
	LAYOUT_FINAL_BLOOM,
	LAYOUT_FINAL_EFFECTS,
	LAYOUT_FINAL_EFFECTS_DEPTH_MS,
	LAYOUT_FRAME,
	LAYOUT_FRAME_PARALLAX,
	LAYOUT_INSTANCE_INDEX,
	LAYOUT_JOINTS,
	LAYOUT_LIGHT_CLUSTERS,
	LAYOUT_LIGHT_DEPTH,
	LAYOUT_LIGHT_DEPTH_MS,
	LAYOUT_MATERIAL_MAPS,
	LAYOUT_MATERIAL_MAPS_PARALLAX,
	LAYOUT_MATERIAL_MAPS_SCENE,
	LAYOUT_MATERIAL_SCENE,
	LAYOUT_MOMENT_COMPOSITE,
	LAYOUT_MOMENT_DEPTH_MS,
	LAYOUT_MOMENT_FRAME,
	LAYOUT_MOMENT_SMAA_BLEND,
	LAYOUT_MOMENT_SMAA_EDGES,
	LAYOUT_MOMENT_SMAA_RESOLVE,
	LAYOUT_MOTION_FRAME,
	LAYOUT_PARTICLE,
	LAYOUT_PARTICLE_DEPTH_MS,
	LAYOUT_PARTICLE_FRAME,
	LAYOUT_PARTICLE_SCENE_DEPTH,
	LAYOUT_SKIN,
	LAYOUT_SSR_REDUCE,
	LAYOUT_SSR_TRACE,
	LAYOUT_SUBSURFACE_BLUR,
	LAYOUT_SUBSURFACE_COMPOSITE,
	LAYOUT_SUBSURFACE_COMPOSITE_MS,
	LAYOUT_SUN_REACH,
	LAYOUT_TAA,
	LAYOUT_TAA_MS,
	LAYOUT_TEXTURES,
	LAYOUT_TRANSMISSION_COPY_MS,
	LAYOUT_VIEW_COPY,
	LAYOUT_WEIGHTED_COMPOSITE,
	LAYOUT_WEIGHTED_DEPTH_MS,
	PERMUTATION_ALPHA_MASK,
	PERMUTATION_CASTER,
	PERMUTATION_DEPTH_MULTISAMPLED,
	PERMUTATION_DISPLACEMENT,
	PERMUTATION_INSTANCE_INDEX,
	PERMUTATION_LOD_FADE,
	PERMUTATION_MOTION,
	PERMUTATION_PARALLAX,
	PERMUTATION_PICK,
	PERMUTATION_PREPASS,
	PERMUTATION_SKIN,
	PERMUTATION_VERTEX_COLOR,
	PERMUTATION_VERTEX_TANGENT,
	SIZE_INDEX_STRIDE,
	SIZE_INSTANCE_STRIDE,
	SIZE_MAP_SLOTS,
	SIZE_MOTION_INSTANCE_STRIDE,
	STATE_ALPHA_TO_COVERAGE,
	STATE_BLEND,
	STATE_BLEND_ADDITIVE,
	STATE_BLEND_MIN,
	STATE_BLEND_MULTIPLY,
	STATE_BLEND_NORMAL,
	STATE_COLOR_RED_ONLY,
	STATE_CULL_FRONT,
	STATE_CULL_NONE,
	STATE_DEPTH_EQUAL,
	STATE_DEPTH_OR_EQUAL,
	STATE_LINE_LIST,
	STATE_MIRRORED,
	STATE_NO_COLOR_WRITE,
	STATE_NO_DEPTH_TEST,
	STATE_NO_DEPTH_WRITE,
	TEMPLATE_ACCUMULATE,
	TEMPLATE_AO,
	TEMPLATE_AO_DENOISE,
	TEMPLATE_AO_DEPTH,
	TEMPLATE_AO_DEPTH_MS,
	TEMPLATE_BACKGROUND,
	TEMPLATE_BACKGROUND_ATMOSPHERE,
	TEMPLATE_BACKGROUND_ATMOSPHERE_STARS,
	TEMPLATE_BACKGROUND_CLOUD_LAYERS,
	TEMPLATE_BACKGROUND_CLOUD_LAYERS_HISTORY,
	TEMPLATE_BACKGROUND_CLOUDS,
	TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE,
	TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE_HISTORY,
	TEMPLATE_BACKGROUND_CLOUDS_HISTORY,
	TEMPLATE_BACKGROUND_CUBE,
	TEMPLATE_BACKGROUND_SKY,
	TEMPLATE_BLOOM,
	TEMPLATE_BOUNCE_DENOISE,
	TEMPLATE_BOUNCE_ESTIMATE,
	TEMPLATE_BOUNCE_MEASURE,
	TEMPLATE_BOUNCE_TRACE,
	TEMPLATE_CAPSULE,
	TEMPLATE_CLOUD_BUBBLES,
	TEMPLATE_CLOUD_KEPT,
	TEMPLATE_CLOUD_KEPT_ATMOSPHERE,
	TEMPLATE_CLOUD_KEPT_LAYERS,
	TEMPLATE_CLOUD_LIGHT,
	TEMPLATE_CLOUD_MARCH,
	TEMPLATE_CLOUD_MARCH_ATMOSPHERE,
	TEMPLATE_CLOUD_MARCH_LAYERS,
	TEMPLATE_CLOUD_SHADOW_LAYERS,
	TEMPLATE_CLUSTER,
	TEMPLATE_CULL,
	TEMPLATE_CULL_ORDER,
	TEMPLATE_CULL_ORDER_PLACE,
	TEMPLATE_CULL_ORDER_PREFIX,
	TEMPLATE_DEBUG_LINES,
	TEMPLATE_DEBUG_LIT_CHANNEL,
	TEMPLATE_DEBUG_LIT_CHANNEL_MAPS,
	TEMPLATE_DEBUG_VIEW,
	TEMPLATE_DECAL,
	TEMPLATE_DECAL_MAPS,
	TEMPLATE_DEPTH_PYRAMID,
	TEMPLATE_DOF_BLUR,
	TEMPLATE_DOF_COMPOSITE,
	TEMPLATE_DOF_COMPOSITE_MS,
	TEMPLATE_DOF_FILTER,
	TEMPLATE_DOF_SETUP,
	TEMPLATE_DOF_SETUP_MS,
	TEMPLATE_EXPOSURE_ADAPT,
	TEMPLATE_EXPOSURE_ADAPT_HISTOGRAM,
	TEMPLATE_EXPOSURE_HISTOGRAM,
	TEMPLATE_EXPOSURE_LUMINANCE,
	TEMPLATE_FEATURE_ROWS,
	TEMPLATE_FINAL,
	TEMPLATE_FINAL_BLOOM,
	TEMPLATE_FOG_APPLY,
	TEMPLATE_FOG_APPLY_MS,
	TEMPLATE_FOG_BLOCK,
	TEMPLATE_FOG_LIGHT,
	TEMPLATE_FOG_SUM,
	TEMPLATE_INSTANCED_LIT,
	TEMPLATE_INSTANCED_LIT_LOOKUP,
	TEMPLATE_INSTANCED_STANDARD_MAPS,
	TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
	TEMPLATE_INSTANCED_TEXCOORDS,
	TEMPLATE_INSTANCED_UNLIT,
	TEMPLATE_INSTANCED_UNLIT_MAP,
	TEMPLATE_LIGHT_COUNT,
	TEMPLATE_LIGHT_DEPTH,
	TEMPLATE_LIGHT_DEPTH_CLEAR,
	TEMPLATE_LIGHT_DEPTH_CLEAR_MS,
	TEMPLATE_LIGHT_DEPTH_MS,
	TEMPLATE_LIGHT_FIT,
	TEMPLATE_LIGHT_MAP_VIEW,
	TEMPLATE_LIGHT_MAP_VIEW_MAPS,
	TEMPLATE_LIGHT_PLACE,
	TEMPLATE_LIGHT_WRITE,
	TEMPLATE_LINE,
	TEMPLATE_LINE_LIT,
	TEMPLATE_LOCAL_EXPOSURE_ATLAS,
	TEMPLATE_LOCAL_EXPOSURE_GRID,
	TEMPLATE_LOCAL_EXPOSURE_LIGHT,
	TEMPLATE_MOMENT_COMPOSITE,
	TEMPLATE_MOMENT_DEPTH,
	TEMPLATE_MOMENT_LIT,
	TEMPLATE_MOMENT_SMAA_BLEND,
	TEMPLATE_MOMENT_SMAA_EDGES,
	TEMPLATE_MOMENT_SMAA_RESOLVE,
	TEMPLATE_MOMENT_SPRITE,
	TEMPLATE_MOMENT_SPRITE_MAP,
	TEMPLATE_MOMENT_STANDARD_MAPS,
	TEMPLATE_MOMENT_UNLIT,
	TEMPLATE_MOMENT_UNLIT_MAP,
	TEMPLATE_MOTION,
	TEMPLATE_MOTION_BLUR_GATHER,
	TEMPLATE_MOTION_BLUR_LONGEST,
	TEMPLATE_MOTION_BLUR_SETUP,
	TEMPLATE_MOTION_BLUR_SETUP_MS,
	TEMPLATE_MOTION_BLUR_SPREAD,
	TEMPLATE_MOTION_VIEW,
	TEMPLATE_OCCLUSION_EARLY,
	TEMPLATE_OCCLUSION_LATE,
	TEMPLATE_OUTLINE_MASK,
	TEMPLATE_PARTICLE,
	TEMPLATE_PARTICLE_DEPTH,
	TEMPLATE_PARTICLE_DEPTH_MS,
	TEMPLATE_PARTICLE_LIT,
	TEMPLATE_PARTICLE_LIT_MAP,
	TEMPLATE_PARTICLE_MAP,
	TEMPLATE_PARTICLE_STRIP,
	TEMPLATE_PARTICLE_STRIP_LIT,
	TEMPLATE_PICK,
	TEMPLATE_PICK_MAPS,
	TEMPLATE_PICK_RESOLVE,
	TEMPLATE_PICK_TEXTURE_MAPS,
	TEMPLATE_SHADOW_CUTOUT,
	TEMPLATE_SHADOW_CUTOUT_MAP,
	TEMPLATE_SHADOW_DEPTH,
	TEMPLATE_SHADOW_TINT,
	TEMPLATE_SHADOW_TINT_CUTOUT,
	TEMPLATE_SHADOW_TINT_CUTOUT_MAP,
	TEMPLATE_SINGLE_COMPOSITE,
	TEMPLATE_SINGLE_DEPTH,
	TEMPLATE_SKIN,
	TEMPLATE_SKY_TABLE,
	TEMPLATE_SPRITE,
	TEMPLATE_SPRITE_MAP,
	TEMPLATE_SSR_REDUCE,
	TEMPLATE_SSR_TRACE,
	TEMPLATE_SUBSURFACE,
	TEMPLATE_SUBSURFACE_BLUR,
	TEMPLATE_SUBSURFACE_COMPOSITE,
	TEMPLATE_SUBSURFACE_COMPOSITE_MS,
	TEMPLATE_SUBSURFACE_MAPS,
	TEMPLATE_SUN_REACH,
	TEMPLATE_TAA_COPY,
	TEMPLATE_TAA_RESOLVE,
	TEMPLATE_TAA_RESOLVE_MS,
	TEMPLATE_TONE_MASK,
	TEMPLATE_TRANSMISSION_COPY,
	TEMPLATE_UPSCALE_CONVERT,
	TEMPLATE_UPSCALE_TEMPORAL,
	TEMPLATE_VIEW_COPY,
	TEMPLATE_WEIGHTED_COMPOSITE,
	TEMPLATE_WEIGHTED_DEPTH,
	VERTEX_INSTANCE_LOCATION,
	VERTEX_TYPE_F32,
	VERTEX_TYPE_SINT8,
	VERTEX_TYPE_SINT16,
	VERTEX_TYPE_SNORM8,
	VERTEX_TYPE_SNORM16,
	VERTEX_TYPE_UINT8,
	VERTEX_TYPE_UINT16,
	VERTEX_TYPE_UNORM8,
	VERTEX_TYPE_UNORM16,
} from '../../generated/gpu';
import type {
	DeviceShaders,
	ShaderVariants,
	WgslPipeline,
	WgslShader,
} from '../../generated/shaders';
import type { CustomShader } from '../../shared/images';
import type { LeftOutPart } from '../../shared/left-out';
import { drawsTwoColors } from '../build-kinds';
import type { BuildQueue } from '../build-queue';
import { CAPSULE_RECORDS } from '../capsule-records';
import { debugShader } from '../debug-shaders';
import { cloudsOnly, type LateCode } from '../late-code';
import { LINE_VERTICES } from '../line-vertices';
import { PARTICLE_RECORDS, STRIP_RECORDS } from '../particle-records';
import { pipelineName } from '../pipeline-name';
import {
	listedWord,
	MissingVariantError,
	missingShaderError,
	missingVariant,
	variantFor,
} from '../variants';
import {
	plainScale,
	type VertexAttribute,
	variantLocations,
	vertexAttribute,
	vertexStride,
} from '../vertex-format';
import { entryPart } from './entry-part';
import { atFullSize } from './full-size-maps';
import { leaveOut } from './leave-out';
import { overridesOf, readConstants } from './override-reads';

declare const __NULL3D_DEV__: boolean | undefined;

/**
 * True in development builds, which add the debug views' templates. This file reads the constant
 * itself, as the files that load on first use do. It loads with its GPU path's renderers, apart from
 * the start's files, so a check through the shared constant would keep the debug views' shaders in
 * the start's files of a production build. A check that folds within this file drops them.
 */
const DEV: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;

/** The WebGPU build of a shader variant. */
export function wgslOf<Pipeline extends string>(variant: {
	wgsl: WgslShader<Pipeline> | null;
}): WgslShader<Pipeline> {
	if (!variant.wgsl) throw new Error('a shader variant has no WebGPU build');
	return variant.wgsl;
}

/** How the backend builds the render pipelines of one template. */
export interface RenderTemplate {
	/** A name for the browser's messages. */
	readonly label: string;
	/**
	 * The shader's variants. A pipeline's permutation word picks one, whose WGSL module the
	 * backend compiles once for every pipeline that draws with it.
	 */
	readonly shader: ShaderVariants;
	/** The render pipeline of the shader that the template draws with. */
	readonly pipeline: string;
	/** True for a template whose shaders take the `scatter` part (`gpu/part-joiner.ts`). */
	readonly scatters?: boolean;
	/** The bind group layout of each group, by layout id, from group 0 on. */
	readonly layouts: readonly number[];
	/**
	 * For a custom effect's template or a decal template: the layouts of its builds that read a
	 * multisampled depth, the pipelines whose permutation has the DEPTH_MULTISAMPLED bit.
	 */
	readonly multisampledLayouts?: readonly number[];
	/**
	 * For a template that draws meshes: the vertex shader locations that it reads from a mesh's
	 * vertices, in slot 0, where each pipeline's vertex format places them.
	 */
	readonly meshLocations?: readonly number[];
	/** For a template that tests masks: the mesh locations that only its ALPHA_MASK builds read. */
	readonly maskLocations?: readonly number[];
	/**
	 * True for the motion template, which reads each vertex's place in the last frame from vertex
	 * buffer slot 2 at location 4: the last frame's copy of a skinned region, or the mesh's own
	 * vertices.
	 */
	readonly lastVertices?: boolean;
	/** The other vertex buffers that the vertex stage reads, by slot, after the mesh's vertices. */
	readonly vertexBuffers: GPUVertexBufferLayout[];
	/**
	 * True for a custom material's draw shader, whose vertex stage makes every vertex: its draws are
	 * objects of the scene, as a mesh template's are, though it reads no mesh.
	 */
	readonly meshless?: boolean;
	/**
	 * True for particles, which are no objects of the scene. When the driver refuses one of their
	 * pipelines twice, their draws draw nothing and the frames go on, as an object's do.
	 */
	readonly skipsRefused?: boolean;
	/**
	 * True for a template whose pipelines draw the depth prepass with their own vertex shader: a
	 * sprite's, or a custom material's, whose vertex offset may move its vertices. The core asks for
	 * the depth template's pipeline instead where a custom material has no offset. A pipeline
	 * with the prepass bit then takes the build without the bit, and a fragment shader that writes
	 * nothing.
	 */
	readonly ownPrepass?: boolean;
	/**
	 * True for a template whose shader has a cut-out build of its own depth prepass, whose fragment
	 * stage keeps a fragment only where the shading keeps every sample of it: a custom material that
	 * names its mask. A masked pair then draws the prepass with that build, which keeps the
	 * fragments that the opaque pass keeps, and a pair without it keeps the empty fragment.
	 */
	readonly prepassCutout?: boolean;
	/**
	 * True for a template whose masked and fading pairs draw the depth prepass with the mask entry
	 * of the build that shades them, which drops the fragments that the shading drops: the standard
	 * and basic materials, each with and without its maps.
	 */
	readonly prepassMaskEntry?: boolean;
	/**
	 * True for a template whose fragment shader runs in pipelines that draw depth only, as the
	 * masked casters' does: it discards the fragments that their alpha cuts. Other templates draw
	 * depth only with no fragment stage.
	 */
	readonly depthFragment?: boolean;
}

/**
 * True when a pipeline of `template` draws the depth prepass with the template's own vertex shader.
 * A displaced material's prepass moves its vertices as its shading does.
 */
function drawsOwnPrepass(template: RenderTemplate, permutation: number): boolean {
	return (
		(permutation & PERMUTATION_PREPASS) !== 0 &&
		(template.ownPrepass === true || (permutation & PERMUTATION_DISPLACEMENT) !== 0)
	);
}

/**
 * The engine's own mesh templates whose masked and fading pairs draw the depth prepass with the mask
 * entry of their shading build: the standard and basic materials, each with and without its maps.
 */
const MASK_ENTRY_PREPASS_TEMPLATES: ReadonlySet<number> = new Set([
	TEMPLATE_INSTANCED_LIT,
	TEMPLATE_INSTANCED_LIT_LOOKUP,
	TEMPLATE_INSTANCED_STANDARD_MAPS,
	TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
	TEMPLATE_INSTANCED_UNLIT,
	TEMPLATE_INSTANCED_UNLIT_MAP,
]);

/** True when a pipeline word drops fragments, by its mask or by its level fade's dither. */
const dropsFragments = (permutation: number) =>
	(permutation & (PERMUTATION_ALPHA_MASK | PERMUTATION_LOD_FADE)) !== 0;

/**
 * True when a pipeline of `template` draws the depth prepass of a masked pair with the template's
 * cut-out prepass build, whose fragment keeps only the fragments that the opaque pass keeps.
 */
function drawsCutoutPrepass(template: RenderTemplate, permutation: number): boolean {
	return (
		template.prepassCutout === true &&
		(permutation & PERMUTATION_PREPASS) !== 0 &&
		dropsFragments(permutation)
	);
}

/**
 * True when a pipeline of `template` draws the depth prepass of a masked or fading pair with the
 * mask entry of the build that shades the pair.
 */
function drawsMaskEntryPrepass(template: RenderTemplate, permutation: number): boolean {
	return (
		template.prepassMaskEntry === true &&
		(permutation & PERMUTATION_PREPASS) !== 0 &&
		dropsFragments(permutation)
	);
}

/**
 * True when a prepass pipeline of `template` takes the build that shades: with an empty fragment
 * where the template draws its own vertices, or with the build's mask entry for a pair that drops
 * fragments. A masked pair of a template with a cut-out prepass build takes that build instead.
 */
function drawsShadingBuild(template: RenderTemplate, permutation: number): boolean {
	return (
		(drawsOwnPrepass(template, permutation) && !drawsCutoutPrepass(template, permutation)) ||
		drawsMaskEntryPrepass(template, permutation)
	);
}

/** A shader module and its text, with the number of pipeline stages being built that hold it. */
interface HeldModule {
	readonly module: GPUShaderModule;
	readonly code: string;
	uses: number;
}

/**
 * The shader of an add-on's compute pass: a whole WGSL module with a `@compute` entry point, whose
 * pipelines run it once for each workgroup of a dispatch.
 */
export interface ComputeTemplate {
	/** The shader's builds, which hold the module for WebGPU. */
	readonly shader: ShaderVariants;
}

/**
 * The bit of a compute pass's format code that says the pass samples textures at group 1. The core
 * sets it when the pass has textures, and clears it otherwise, since a pipeline layout with a
 * group that nothing binds fails its dispatch.
 */
export const COMPUTE_MAPS_BIT = 1 << 8;

/**
 * The bit of a compute pass's format code that says the pass keeps two states: each run writes one
 * state as its storage texture and reads the other, so its group 0 also binds the other state as a
 * sampled texture.
 */
export const COMPUTE_HISTORY_BIT = 1 << 9;

/**
 * The bind group layout of an add-on compute pass's group 0 for the target's format code: its
 * block of uniforms, then the storage texture that it fills. A format code of 0 names a pass that
 * fills an instance draw's two buffers instead, with no texture. The maps bit says the pass also
 * samples textures at group 1. The history bit names the layout that also binds the previous
 * state.
 */
export function layoutOfComputeFormat(code: number): number {
	const format = code & ~(COMPUTE_MAPS_BIT | COMPUTE_HISTORY_BIT);
	const history = (code & COMPUTE_HISTORY_BIT) !== 0;
	if (format === 0) return LAYOUT_COMPUTE_INSTANCE_BUFFERS;
	if (history) {
		if (format === FORMAT_R32_FLOAT) return LAYOUT_COMPUTE_HISTORY_R32_FLOAT;
		if (format === FORMAT_RGBA8_UNORM) return LAYOUT_COMPUTE_HISTORY_RGBA8_UNORM;
		return LAYOUT_COMPUTE_HISTORY_RGBA16_FLOAT;
	}
	if (format === FORMAT_R32_FLOAT) return LAYOUT_COMPUTE_R32_FLOAT;
	if (format === FORMAT_RGBA8_UNORM) return LAYOUT_COMPUTE_RGBA8_UNORM;
	return LAYOUT_COMPUTE_RGBA16_FLOAT;
}

/**
 * The name of the `@compute` entry point of a whole WGSL module: the function that the attribute
 * precedes, or `main` for a module without one.
 */
export function computeEntryPoint(source: string): string {
	const at = source.search(/@\s*compute\b/u);
	if (at < 0) return 'main';
	const name = /fn\s+([A-Za-z_][A-Za-z0-9_]*)/u.exec(source.slice(at))?.[1];
	return name ?? 'main';
}

/**
 * The binding of the row values texture of instance batches in the frame group and in the depth
 * template's group, as the frame builder binds it and the mesh shaders declare it.
 */
const ROW_VALUES_BINDING = 16;

/**
 * The binding of the table of object ranges in the frame group and in the depth template's group,
 * which the vertex shaders of custom materials that read an instance's index or an object's id
 * search.
 */
const OBJECT_RANGES_BINDING = 17;

/**
 * The binding of the view's list of reflection probes in the frame group, which the lit shading
 * reads beside the probes' texture array at binding 3 (decision record D-149).
 */
const PROBE_LIST_BINDING = 18;

/**
 * The fragment shader of a prepass that draws with a template's own vertex shader, or into the
 * bounce light's surface term. It keeps every fragment and writes the diffuse share of a surface
 * whose material names none: one, so the gather treats it as a diffuse surface.
 */
const EMPTY_FRAGMENT = '@fragment\nfn fs() -> @location(0) vec4f {\n    return vec4f(1.0);\n}\n';

/** The map slots of a standard material, one texture array and sampler each. */
const MAP_SLOTS = Array.from({ length: SIZE_MAP_SLOTS }, (_, slot) => slot);

/**
 * The binding of the displacement map's texture array in the maps group, after every slot's array
 * and sampler, as the frame builder binds it. Its sampler takes the next binding.
 */
const HEIGHT_BINDING = 2 * SIZE_MAP_SLOTS;

/** The culling shader's compute entry point. */
const CULL_ENTRY_POINT = 'main';

/**
 * The entry points of the culling shader's order passes, by template: the order of each bucket's
 * slice, and the two passes that place a large bucket's copies.
 */
const CULL_ORDER_ENTRY_POINTS: Readonly<Record<number, string>> = {
	[TEMPLATE_CULL_ORDER]: 'order_copies',
	[TEMPLATE_CULL_ORDER_PREFIX]: 'order_prefix',
	[TEMPLATE_CULL_ORDER_PLACE]: 'order_place',
};

/** True for a template that the culling shader's build of the start runs: culling or its order. */
function isCullTemplate(template: number): boolean {
	return template === TEMPLATE_CULL || CULL_ORDER_ENTRY_POINTS[template] !== undefined;
}

/** The culling shader's entry point that a culling template runs. */
function cullEntryPoint(template: number): string {
	return CULL_ORDER_ENTRY_POINTS[template] ?? CULL_ENTRY_POINT;
}

/** The entry points of occlusion culling's two phases, in the culling shader's occlusion build. */
const OCCLUSION_ENTRY_POINTS: Readonly<Record<number, string>> = {
	[TEMPLATE_OCCLUSION_EARLY]: 'early',
	[TEMPLATE_OCCLUSION_LATE]: 'late',
};

/**
 * The skinning pass's builds, by their permutation bits: with the vertex tangent's code for formats
 * that have a tangent, and with the vertex color's for formats whose color the pass morphs.
 */
export const SKIN_BUILDS = [
	0,
	PERMUTATION_VERTEX_TANGENT,
	PERMUTATION_VERTEX_COLOR,
	PERMUTATION_VERTEX_TANGENT | PERMUTATION_VERTEX_COLOR,
] as const;

/** The compute templates of light clustering: each one's entry point in the light clustering shader. */
const LIGHT_ENTRY_POINTS: Readonly<Record<number, string>> = {
	[TEMPLATE_LIGHT_FIT]: 'fit_lights',
	[TEMPLATE_LIGHT_COUNT]: 'count_lights',
	[TEMPLATE_LIGHT_PLACE]: 'place_lights',
	[TEMPLATE_LIGHT_WRITE]: 'write_lights',
};

/** The automatic exposure's compute templates: each one's entry point in the histogram shader. */
const EXPOSURE_ENTRY_POINTS: Readonly<Record<number, string>> = {
	[TEMPLATE_EXPOSURE_HISTOGRAM]: 'histogram_main',
	[TEMPLATE_EXPOSURE_ADAPT_HISTOGRAM]: 'adapt_main',
};

/** The compacted instance that a mesh draw's instances read: its matrix rows, then its ids. */

const INSTANCE_BUFFERS: GPUVertexBufferLayout[] = [
	{
		arrayStride: SIZE_INSTANCE_STRIDE,
		stepMode: 'instance',
		attributes: [
			{ shaderLocation: VERTEX_INSTANCE_LOCATION, offset: 0, format: 'float32x4' },
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 1, offset: 16, format: 'float32x4' },
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 2, offset: 32, format: 'float32x4' },
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 3, offset: 48, format: 'uint32x4' },
		],
	},
];

/**
 * The motion view's compacted instance: the matrix rows and the ids, then the rows of the last
 * frame's matrix at locations 13 to 15.
 */
const MOTION_INSTANCE_BUFFERS: GPUVertexBufferLayout[] = [
	{
		arrayStride: SIZE_MOTION_INSTANCE_STRIDE,
		stepMode: 'instance',
		attributes: [
			...(INSTANCE_BUFFERS[0] as GPUVertexBufferLayout).attributes,
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 4, offset: 64, format: 'float32x4' },
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 5, offset: 80, format: 'float32x4' },
			{ shaderLocation: VERTEX_INSTANCE_LOCATION + 6, offset: 96, format: 'float32x4' },
		],
	},
];

/** The location of the last frame's place of each vertex in the motion template. */
const LAST_POSITION_LOCATION = 4;

/**
 * The compacted index that a mesh draw's instances read in the builds that read their instances by
 * index: the source's index, from which the vertex shader reads the rest.
 */
const INDEX_BUFFERS: GPUVertexBufferLayout[] = [
	{
		arrayStride: SIZE_INDEX_STRIDE,
		stepMode: 'instance',
		attributes: [{ shaderLocation: VERTEX_INSTANCE_LOCATION, offset: 0, format: 'uint32' }],
	},
];

/**
 * The blend state of each blend mode, whose fragments write color premultiplied by alpha, as
 * three.js blends with `premultipliedAlpha`: normal blending covers the target, additive blending
 * adds light to it, and multiply blending tints it and keeps its alpha.
 */
const BLENDS: Readonly<Record<number, GPUBlendState>> = {
	[STATE_BLEND_NORMAL]: {
		color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
		alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
	},
	[STATE_BLEND_ADDITIVE]: {
		color: { srcFactor: 'one', dstFactor: 'one' },
		alpha: { srcFactor: 'one', dstFactor: 'one' },
	},
	[STATE_BLEND_MULTIPLY]: {
		color: { srcFactor: 'dst', dstFactor: 'one-minus-src-alpha' },
		alpha: { srcFactor: 'zero', dstFactor: 'one' },
	},
	[STATE_BLEND_MIN]: {
		color: { srcFactor: 'one', dstFactor: 'one', operation: 'min' },
		alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'min' },
	},
};

/** The formats whose mip levels the GPU makes: 8-bit color, as the draw list allows. */
const MIP_FORMATS: readonly GPUTextureFormat[] = ['rgba8unorm', 'rgba8unorm-srgb'];

/** The write mask of every color channel, as `GPUColorWrite.ALL` holds it. */
const ALL_CHANNELS = 0xf;

/**
 * The color targets of a pipeline of `template` that draws into `colorFormat`. The weighted
 * layer's pipelines draw into a second target too, its coverage sum in one 16-bit float
 * (`drawsTwoColors`). Both targets blend the same way, as compatibility mode requires.
 */
function colorTargets(
	colorFormat: GPUTextureFormat,
	template: number,
	permutation: number,
	stateFlags: number,
): GPUColorTargetState[] {
	const blend =
		stateFlags & STATE_BLEND_MIN ? BLENDS[STATE_BLEND_MIN] : BLENDS[stateFlags & STATE_BLEND];
	const writeMask =
		stateFlags & STATE_NO_COLOR_WRITE ? 0 : stateFlags & STATE_COLOR_RED_ONLY ? 1 : ALL_CHANNELS;
	const first: GPUColorTargetState = { format: colorFormat, blend, writeMask };
	return drawsTwoColors(template, permutation)
		? [first, { format: 'r16float', blend, writeMask }]
		: [first];
}

/**
 * The depth test of a pipeline's state flags, in reversed depth: nearer surfaces pass, every one
 * passes without the test, only the surface at the target's depth passes after the depth prepass,
 * and a background at the far plane passes where no object wrote depth.
 */
function depthCompare(stateFlags: number): GPUCompareFunction {
	if (stateFlags & STATE_NO_DEPTH_TEST) return 'always';
	if (stateFlags & STATE_DEPTH_OR_EQUAL) return 'greater-equal';
	return stateFlags & STATE_DEPTH_EQUAL ? 'equal' : 'greater';
}

/**
 * WebGPU's vertex format of each vertex attribute type, by code, for attributes that shaders read
 * as floats. WebGPU has no format that reads plain integers as whole floats, so it reads them as
 * their normalized twins, and the shader multiplies them back (`plainScale`).
 */
const FLOAT_READS: Readonly<Record<number, string>> = {
	[VERTEX_TYPE_F32]: 'float32',
	[VERTEX_TYPE_UNORM8]: 'unorm8',
	[VERTEX_TYPE_SNORM8]: 'snorm8',
	[VERTEX_TYPE_UNORM16]: 'unorm16',
	[VERTEX_TYPE_SNORM16]: 'snorm16',
	[VERTEX_TYPE_UINT8]: 'unorm8',
	[VERTEX_TYPE_SINT8]: 'snorm8',
	[VERTEX_TYPE_UINT16]: 'unorm16',
	[VERTEX_TYPE_SINT16]: 'snorm16',
};

/** WebGPU's vertex format of each plain integer type, by code, for attributes read as integers. */
const WHOLE_READS: Readonly<Record<number, string>> = {
	[VERTEX_TYPE_UINT8]: 'uint8',
	[VERTEX_TYPE_SINT8]: 'sint8',
	[VERTEX_TYPE_UINT16]: 'uint16',
	[VERTEX_TYPE_SINT16]: 'sint16',
};

/** The WebGPU vertex format that reads an attribute. */
export function gpuVertexFormat(attribute: VertexAttribute): GPUVertexFormat {
	const base = attribute.integer ? WHOLE_READS[attribute.type] : FLOAT_READS[attribute.type];
	if (!base) throw new Error(`no WebGPU vertex format reads vertex type ${attribute.type}`);
	return (attribute.size === 1 ? base : `${base}x${attribute.size}`) as GPUVertexFormat;
}

/** The id of the pipeline constant that scales the attribute at a location: 1000 plus it. */
const SCALE_ID = 1000;
/** The id of the skinning pass's pipeline constant that writes normals and tangents in 8 bits. */
const NARROW_DIRECTIONS_ID = 1100;

/**
 * True when the bit that the leaf cards share with multisampled depth means leaf cards to a
 * template. The template's own layouts say so, and not the builds its shader holds, because those
 * arrive file by file and a pipeline can be asked for between two arrivals.
 */
function readsCards(t: RenderTemplate): boolean {
	return t.multisampledLayouts === undefined;
}

/** The mesh locations that a template's variant reads, or undefined for a template without meshes. */
function meshLocations(t: RenderTemplate, permutation: number): number[] | undefined {
	if (!t.meshLocations) return undefined;
	const masked = t.maskLocations && permutation & PERMUTATION_ALPHA_MASK ? t.maskLocations : [];
	return variantLocations([...t.meshLocations, ...masked], permutation, readsCards(t));
}

/**
 * The vertex buffers of a template's pipeline: a mesh's vertices first, for a template that draws
 * meshes, with each location it reads where the vertex format places it. The variants with vertex
 * colors read the mesh's colors too. The builds that read their instances by index take an index
 * per instance in place of the template's compacted instance.
 */
function vertexBuffers(
	t: RenderTemplate,
	vertexFormat: number,
	permutation: number,
): GPUVertexBufferLayout[] {
	const locations = meshLocations(t, permutation);
	if (!locations) return t.vertexBuffers;
	const instances =
		permutation & PERMUTATION_INSTANCE_INDEX
			? INDEX_BUFFERS
			: permutation & PERMUTATION_MOTION
				? MOTION_INSTANCE_BUFFERS
				: t.vertexBuffers;
	const attributes = locations.map((shaderLocation): GPUVertexAttribute => {
		const attribute = vertexAttribute(vertexFormat, shaderLocation);
		if (!attribute)
			throw new Error(
				`vertex format ${vertexFormat} has no attribute at ${shaderLocation} (template ${t.label}, permutation ${permutation})`,
			);
		return { shaderLocation, offset: attribute.offset, format: gpuVertexFormat(attribute) };
	});
	const mesh: GPUVertexBufferLayout = {
		arrayStride: vertexStride(vertexFormat),
		stepMode: 'vertex',
		attributes,
	};
	if (!t.lastVertices) return [mesh, ...instances];
	const position = attributes.find((attribute) => attribute.shaderLocation === 0);
	if (!position) throw new Error(`vertex format ${vertexFormat} has no position`);
	const last: GPUVertexBufferLayout = {
		arrayStride: mesh.arrayStride,
		stepMode: 'vertex',
		attributes: [{ ...position, shaderLocation: LAST_POSITION_LOCATION }],
	};
	return [mesh, ...instances, last];
}

/**
 * The pipeline constants that scale a mesh's plain integer attributes back to whole values, for
 * each location the variant reads. The vertex stage takes those whose override it reads
 * (`readConstants`), and a shader that reads none reads such attributes as fractions.
 */
function scaleConstants(
	t: RenderTemplate,
	vertexFormat: number,
	permutation: number,
): Record<string, number> | undefined {
	let constants: Record<string, number> | undefined;
	for (const location of meshLocations(t, permutation) ?? []) {
		const attribute = vertexAttribute(vertexFormat, location);
		const scale = attribute ? plainScale(attribute) : 1;
		if (scale === 1) continue;
		constants ??= {};
		constants[SCALE_ID + location] = scale;
	}
	return constants;
}

export class Pipelines {
	/**
	 * True when the skinning pass writes normals and tangents as 32-bit floats, in place of 8-bit
	 * integers, as the core's skinned vertex format then has them. Only the switch that measures
	 * the two asks for it.
	 */
	floatSkinnedDirections = false;
	private readonly layouts: (GPUBindGroupLayout | undefined)[] = [];
	/** The layouts that only some devices bind, which the first pipeline or bind group to use them makes. */
	private readonly laterLayouts: (GPUBindGroupLayoutDescriptor | undefined)[] = [];
	private readonly templates: (RenderTemplate | undefined)[] = [];
	/** The add-on compute passes' shaders, by their compute pipeline template. */
	private readonly computeTemplates = new Map<number, ComputeTemplate>();
	/** Each compute pass's pipeline layout, by the layout of its group 0. */
	private readonly computeLayouts = new Map<number, GPUPipelineLayout>();
	/**
	 * Each template's pipeline layouts, made for their first pipelines, by the groups after the
	 * template's own: the joint texture's for the builds that skin in the vertex shader, then the
	 * view's index group for the builds that read their instances by index.
	 */
	private readonly pipelineLayouts = new Map<number, GPUPipelineLayout>();
	private readonly cullLayout: GPUPipelineLayout;
	private readonly cull: WgslShader | undefined;
	/**
	 * The builds of occlusion culling's two phases and of its depth pyramid, which arrive with the
	 * occlusion feature's shader file.
	 */
	private readonly occlusion: ShaderVariants;
	/** The motion view's culling build, which arrives with the motion feature's shader file. */
	private readonly cullMotion: ShaderVariants;
	private readonly pyramid: ShaderVariants;
	private readonly pyramidLayout: GPUPipelineLayout;
	/**
	 * The conversion of a feature-instance draw's world rows to camera-relative rows, which the
	 * engine dispatches once for each draw in a frame that holds one (D-229).
	 */
	private readonly featureRows: ShaderVariants;
	/** The conversion's pipeline layout, made at its first pipeline. */
	private featureRowsLayout: GPUPipelineLayout | undefined;
	/**
	 * The cluster pass's builds, which arrive with the cluster levels feature's shader file. It is
	 * read by name so that a build whose generated modules are older than the manifest still type
	 * checks, and the pipeline reports the shader as missing instead.
	 */
	private readonly cluster: ShaderVariants | undefined;
	private readonly clusterLayout: GPUPipelineLayout;
	private readonly lightLayout: GPUPipelineLayout;
	private readonly lightClusters: WgslShader | undefined;
	private readonly lightDepth: WgslShader | undefined;
	private readonly lightDepthMs: WgslShader | undefined;
	private readonly lightDepthLayout: GPUPipelineLayout;
	private readonly lightDepthMsLayout: GPUPipelineLayout;
	private readonly skinLayout: GPUPipelineLayout;
	/** The skinning pass's builds, which arrive with the skinning feature's shader file. */
	private readonly skin: ShaderVariants;
	/** The automatic exposure's histogram steps, which arrive with the exposure feature's file. */
	private readonly exposureHistogram: ShaderVariants;
	/** The histogram steps' pipeline layout, made at their first pipeline. */
	private exposureLayout: GPUPipelineLayout | undefined;
	private readonly mipmap: WgslShader | undefined;
	/**
	 * The shader modules that the pipelines being built still need, by shader and by the entry point
	 * whose part of the shader each holds, or '' for a whole one. A module is released once its last
	 * pipeline settles: each live module costs about a megabyte in Safari's GPU process, whose
	 * budget is small. A prepared module that no pipeline uses waits with a count of zero until the
	 * first drawn frame.
	 */
	private readonly modules = new Map<WgslShader, Map<string, HeldModule>>();
	/** The same modules by their text, so equal parts of two shaders share one. */
	private readonly modulesByCode = new Map<string, HeldModule>();
	/** The overrides that each shader's entry points read, by entry point. */
	private readonly overrideReads = new WeakMap<WgslShader, Map<string, ReadonlySet<number>>>();
	/** The modules that each descriptor holds, so building its pipeline releases them. */
	private readonly descriptorModules = new WeakMap<object, HeldModule[]>();
	/** The module of the fragment shader that writes nothing, made at its first use. */
	private emptyFragment: GPUShaderModule | undefined;
	/** The pipelines that make mip levels, by the format they draw. */
	private readonly mipPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
	private readonly scalePipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

	/**
	 * A canvas pixel's width over a drawn pixel's, by which the shaders of the scene measure while
	 * the temporal upscale rebuilds the canvas from a smaller picture: 1 without it.
	 */
	pixelShare = 1;
	/** The builds that measure by the canvas's pixels, by the shader that each comes from. */
	private readonly canvasShaders = new WeakMap<WgslShader, WgslShader>();

	/** `shaders` are the WGSL builds that the device loaded, with the bits that it fixes. */
	constructor(
		private readonly device: GPUDevice,
		shaders: DeviceShaders,
		private readonly late?: LateCode,
		private readonly leftOut: readonly LeftOutPart[] = [],
	) {
		const fragment = GPUShaderStage.FRAGMENT;
		// The frame's constants and the material table, which depth-only pipelines read too, then
		// the materials' custom values, the row values of instance batches and the table of object
		// ranges, which the vertex shaders of custom materials' shadow casters read too.
		const frameEntries: GPUBindGroupLayoutEntry[] = [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | fragment,
				buffer: { type: 'uniform' },
			},
			{ binding: 1, visibility: fragment, buffer: { type: 'read-only-storage' } },
		];
		const rowValues: GPUBindGroupLayoutEntry = {
			binding: ROW_VALUES_BINDING,
			visibility: GPUShaderStage.VERTEX,
			texture: { sampleType: 'unfilterable-float' },
		};
		const objectRanges: GPUBindGroupLayoutEntry = {
			binding: OBJECT_RANGES_BINDING,
			visibility: GPUShaderStage.VERTEX,
			buffer: { type: 'uniform' },
		};
		this.defineLayout(LAYOUT_DEPTH, 'depth', [
			...frameEntries,
			{
				// A custom material's caster reads its row of values in the vertex stage, and its
				// fragment stage, where it declares a coverage function, reads that row too.
				binding: 2,
				visibility: GPUShaderStage.VERTEX | fragment,
				texture: { sampleType: 'unfilterable-float' },
			},
			rowValues,
			objectRanges,
		]);
		// The materials' custom values, with the table of specular terms in the columns after the
		// first rows, the light tables and the reflection probes' maps in the layers of one array,
		// then the shadow map, whose depths the receivers read as floats, the sampler that compares
		// depths in the shadow atlas, the cascades, the camera's light grid and light list, the
		// shadow atlas of point and spot lights with its tiles, the light probe grids' 3D texture,
		// ambient occlusion's texture, which the lit shading reads with textureLoad, the
		// environment's cube map with its filtering sampler, the sampler that reads four texels of
		// the shadow map at once, the copy of the opaque color that surfaces which let light through
		// sample with the environment's sampler, the row values of instance batches and the table
		// of object ranges, which only vertex shaders read, and the view's list of reflection
		// probes.
		const probeGrid: GPUBindGroupLayoutEntry = {
			binding: 10,
			visibility: fragment,
			texture: { viewDimension: '3d' },
		};
		const transmission: GPUBindGroupLayoutEntry = {
			binding: 15,
			visibility: fragment,
			texture: { viewDimension: '2d-array' },
		};
		const frame: GPUBindGroupLayoutEntry[] = [
			...frameEntries,
			{
				binding: 2,
				visibility: GPUShaderStage.VERTEX | fragment,
				texture: { sampleType: 'unfilterable-float' },
			},
			{ binding: 3, visibility: fragment, texture: { viewDimension: '2d-array' } },
			{
				binding: 4,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
			{ binding: 5, visibility: fragment, sampler: { type: 'comparison' } },
			{ binding: 6, visibility: fragment, buffer: { type: 'uniform' } },
			// The light grid and the light list of the camera's point and spot lights.
			{ binding: 7, visibility: fragment, buffer: { type: 'read-only-storage' } },
			{ binding: 8, visibility: fragment, buffer: { type: 'read-only-storage' } },
			{
				binding: 9,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
			probeGrid,
			{
				binding: 11,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
			{ binding: 12, visibility: fragment, texture: { viewDimension: 'cube' } },
			{ binding: 13, visibility: fragment, sampler: {} },
			{ binding: 14, visibility: fragment, sampler: { type: 'non-filtering' } },
			transmission,
			rowValues,
			objectRanges,
			{ binding: PROBE_LIST_BINDING, visibility: fragment, buffer: { type: 'uniform' } },
		];
		this.defineLayout(LAYOUT_FRAME, 'frame', frame);
		// The frame group of the builds of parallax occlusion mapping leaves out the copy of the
		// opaque color, which no such build reads: the draw list never pairs parallax with
		// transmission. Their maps' group holds one sampled texture more than any other material's,
		// so this keeps their fragment stage within the default count.
		this.defineLayout(
			LAYOUT_FRAME_PARALLAX,
			'frame with parallax',
			frame.filter((entry) => entry !== transmission),
			true,
		);
		// The decals' frame group leaves out the probe grid, which no decal build reads, so that a
		// decal with maps stays within the default count of sampled textures in the fragment stage.
		// It carries the copy of the opaque color, which the reflections' lit code reads in every
		// lit build, decals included. It is made at the first decal.
		this.defineLayout(
			LAYOUT_DECAL_FRAME,
			'decal frame',
			frame.filter((entry) => entry !== probeGrid),
			true,
		);
		// The motion pass's frame group: the depth group's entries, then the motion block and the last
		// frame's joints, which vertex shaders read, and the table of object ranges for custom
		// materials that read object ids. A custom material's fragment stage reads its row of custom
		// values, where it tests its own coverage, so that texture reaches both stages as it does in
		// the depth group.
		this.defineLayout(LAYOUT_MOTION_FRAME, 'motion frame', [
			...frameEntries,
			{
				binding: 2,
				visibility: GPUShaderStage.VERTEX | fragment,
				texture: { sampleType: 'unfilterable-float' },
			},
			{ binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
			{
				binding: 5,
				visibility: GPUShaderStage.VERTEX,
				texture: { sampleType: 'unfilterable-float' },
			},
			rowValues,
			objectRanges,
		]);
		this.defineLayout(LAYOUT_TEXTURES, 'textures', [
			{ binding: 0, visibility: fragment, texture: { viewDimension: '2d-array' } },
			{ binding: 1, visibility: fragment, sampler: {} },
		]);
		// A texture array for each map slot, then each slot's sampler, then the displacement map's
		// array and sampler. Custom materials' vertex stages sample their textures too, and an
		// add-on's compute pass samples them in its own stage. The displacement map is the vertex
		// stage's alone, so the fragment stage keeps a sampled texture free, apart from the layout
		// of parallax, whose fragment stage reads it too.
		const maps = GPUShaderStage.VERTEX | fragment | GPUShaderStage.COMPUTE;
		const mapEntries = (height: GPUShaderStageFlags): GPUBindGroupLayoutEntry[] => [
			...MAP_SLOTS.map(
				(binding): GPUBindGroupLayoutEntry => ({
					binding,
					visibility: maps,
					texture: { viewDimension: '2d-array' },
				}),
			),
			...MAP_SLOTS.map(
				(slot): GPUBindGroupLayoutEntry => ({
					binding: MAP_SLOTS.length + slot,
					visibility: maps,
					sampler: {},
				}),
			),
			{ binding: HEIGHT_BINDING, visibility: height, texture: { viewDimension: '2d-array' } },
			{ binding: HEIGHT_BINDING + 1, visibility: height, sampler: {} },
		];
		this.defineLayout(LAYOUT_MATERIAL_MAPS, 'material maps', mapEntries(GPUShaderStage.VERTEX));
		this.defineLayout(
			LAYOUT_MATERIAL_MAPS_PARALLAX,
			'material maps with parallax',
			mapEntries(maps),
		);
		// A custom material that reads the copy of the scene's depth takes the maps' group with the
		// last slot and the displacement map left out, which no custom material reads. Its fragment
		// stage then holds the frame group's eight sampled textures, this group's seven and the
		// copy, within the sixteen that every device allows.
		const sceneMaps = MAP_SLOTS.slice(0, MAP_SLOTS.length - 1);
		this.defineLayout(LAYOUT_MATERIAL_MAPS_SCENE, 'material maps with scene depth', [
			...sceneMaps.map(
				(binding): GPUBindGroupLayoutEntry => ({
					binding,
					visibility: maps,
					texture: { viewDimension: '2d-array' },
				}),
			),
			...sceneMaps.map(
				(slot): GPUBindGroupLayoutEntry => ({
					binding: MAP_SLOTS.length + slot,
					visibility: maps,
					sampler: {},
				}),
			),
		]);
		const compute = GPUShaderStage.COMPUTE;
		// The culling pipelines' parameters, the scene's tables, the compacted instances and indirect
		// draws, then the depth pyramid of occlusion culling, whose first word counts the frame's
		// occluders, the cell offsets, the first joint of each skinned source, and the distances
		// between which each source draws. Their history shares the buffer of the indirect draws, as
		// eight storage buffers is all that every device allows a shader stage.
		this.defineLayout(LAYOUT_CULL, 'cull', [
			{ binding: 0, visibility: compute, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 2, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 3, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 4, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 5, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 6, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 7, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 8, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 9, visibility: compute, texture: { sampleType: 'unfilterable-float' } },
			{ binding: 10, visibility: compute, texture: { sampleType: 'uint' } },
			{ binding: 11, visibility: compute, texture: { sampleType: 'unfilterable-float' } },
		]);
		// The cluster levels' pass: one dispatch's parameters at a dynamic offset, the scene's
		// patches and indices, the view's compacted instances and indirect draws, then the view's
		// runs, offsets, index list and draws.
		this.defineLayout(LAYOUT_CLUSTER_CULL, 'cluster cull', [
			{ binding: 0, visibility: compute, buffer: { type: 'uniform', hasDynamicOffset: true } },
			{ binding: 1, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 2, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 3, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 4, visibility: compute, buffer: { type: 'read-only-storage' } },
			{ binding: 5, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 6, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 7, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 8, visibility: compute, buffer: { type: 'storage' } },
		]);
		// A batch's parameters at a dynamic offset, the pyramid, and the occluders' depth, read with
		// textureLoad as a float texture: compatibility mode forbids depth textures in textureLoad.
		this.defineLayout(LAYOUT_DEPTH_PYRAMID, 'depth pyramid', [
			{ binding: 0, visibility: compute, buffer: { type: 'uniform', hasDynamicOffset: true } },
			{ binding: 1, visibility: compute, buffer: { type: 'storage' } },
			{ binding: 2, visibility: compute, texture: { sampleType: 'unfilterable-float' } },
		]);
		// The view's culling parameters, for its row of the cell offsets texture, the world matrices,
		// the bucket table, the bucket records and the cell offsets texture, which the vertex shaders
		// of the builds that read their instances by index read. Compatibility mode may have no storage buffers
		// in vertex shaders, and refuses the layout itself, so only core WebGPU makes and binds it.
		const vertex = GPUShaderStage.VERTEX;
		this.defineLayout(
			LAYOUT_INSTANCE_INDEX,
			'instance index',
			[
				{ binding: 0, visibility: vertex, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: vertex, buffer: { type: 'read-only-storage' } },
				{ binding: 2, visibility: vertex, buffer: { type: 'read-only-storage' } },
				{ binding: 3, visibility: vertex, buffer: { type: 'read-only-storage' } },
				{ binding: 4, visibility: vertex, texture: { sampleType: 'unfilterable-float' } },
			],
			true,
		);
		// Light clustering's parameters, the light list, the light grid that it fills, and the
		// depth reduction that its fit reads.
		this.defineLayout(LAYOUT_LIGHT_CLUSTERS, 'light clusters', [
			{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
			{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
		]);
		// The light clusters' depth reduction: its blocks, the light grid whose header it writes,
		// and the view's depth as a float texture. The multisampled layout reads sample 0.
		this.defineLayout(LAYOUT_LIGHT_DEPTH, 'light depth', [
			{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			{
				binding: 2,
				visibility: GPUShaderStage.COMPUTE,
				texture: { sampleType: 'unfilterable-float' },
			},
		]);
		this.defineLayout(LAYOUT_LIGHT_DEPTH_MS, 'light depth ms', [
			{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			{
				binding: 2,
				visibility: GPUShaderStage.COMPUTE,
				texture: { sampleType: 'unfilterable-float', multisampled: true },
			},
		]);
		// The joint texture, which the builds that skin in the vertex shader read.
		this.defineLayout(LAYOUT_JOINTS, 'joints', [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX,
				texture: { sampleType: 'unfilterable-float' },
			},
		]);
		// The skinning pass's table of formats and parts, a mesh page's vertices, the skinned
		// vertices that it writes, the joint matrices, and the morph textures of deltas and of
		// weights, which it reads with textureLoad.
		const computeData: GPUBindGroupLayoutEntry['texture'] = { sampleType: 'unfilterable-float' };
		this.defineLayout(LAYOUT_SKIN, 'skin', [
			{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
			{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			{ binding: 3, visibility: GPUShaderStage.COMPUTE, texture: computeData },
			{ binding: 4, visibility: GPUShaderStage.COMPUTE, texture: computeData },
			{ binding: 5, visibility: GPUShaderStage.COMPUTE, texture: computeData },
		]);
		// Group 0 of an add-on's compute pass: its block of uniforms, then the storage texture that
		// it fills. The storage texture's format is part of the layout, so a pass of another
		// format takes the layout of that format. Shaders read the target as an array of one
		// layer, as they sample every pass's target.
		const computeEntries = (format: GPUTextureFormat): GPUBindGroupLayoutEntry[] => [
			{ binding: 0, visibility: compute, buffer: { type: 'uniform' } },
			{
				binding: 1,
				visibility: compute,
				storageTexture: { access: 'write-only', format, viewDimension: '2d-array' },
			},
		];
		this.defineLayout(
			LAYOUT_COMPUTE_RGBA16_FLOAT,
			'compute rgba16float',
			computeEntries('rgba16float'),
			true,
		);
		this.defineLayout(
			LAYOUT_COMPUTE_R32_FLOAT,
			'compute r32float',
			computeEntries('r32float'),
			true,
		);
		this.defineLayout(
			LAYOUT_COMPUTE_RGBA8_UNORM,
			'compute rgba8unorm',
			computeEntries('rgba8unorm'),
			true,
		);
		// Group 0 of a compute pass that keeps two states: its block of uniforms, the state that
		// this run writes as a storage texture, and the state of the run before, which the shader
		// reads. Each run binds a view of one state's layers, so no subresource is both written
		// and read in one dispatch.
		const historyEntries = (
			format: GPUTextureFormat,
			sampleType: GPUTextureSampleType,
		): GPUBindGroupLayoutEntry[] => [
			...computeEntries(format),
			{ binding: 2, visibility: compute, texture: { sampleType, viewDimension: '2d-array' } },
		];
		this.defineLayout(
			LAYOUT_COMPUTE_HISTORY_RGBA16_FLOAT,
			'compute history rgba16float',
			historyEntries('rgba16float', 'float'),
			true,
		);
		this.defineLayout(
			LAYOUT_COMPUTE_HISTORY_R32_FLOAT,
			'compute history r32float',
			historyEntries('r32float', 'unfilterable-float'),
			true,
		);
		this.defineLayout(
			LAYOUT_COMPUTE_HISTORY_RGBA8_UNORM,
			'compute history rgba8unorm',
			historyEntries('rgba8unorm', 'float'),
			true,
		);
		// Group 0 of an add-on's compute pass that fills an instance draw: its block of uniforms,
		// the draw's count word and its per-instance rows, both read and written as storage.
		this.defineLayout(
			LAYOUT_COMPUTE_INSTANCE_BUFFERS,
			'compute instance buffers',
			[
				{ binding: 0, visibility: compute, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: compute, buffer: { type: 'storage' } },
				{ binding: 2, visibility: compute, buffer: { type: 'storage' } },
			],
			true,
		);
		// Group 0 of the conversion of a feature-instance draw's world rows: its block of
		// uniforms, which holds the camera's world position, the draw's count word and world rows,
		// which it reads, and the camera-relative rows that it writes.
		this.defineLayout(
			LAYOUT_FEATURE_ROWS,
			'feature rows',
			[
				{ binding: 0, visibility: compute, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: compute, buffer: { type: 'read-only-storage' } },
				{ binding: 2, visibility: compute, buffer: { type: 'read-only-storage' } },
				{ binding: 3, visibility: compute, buffer: { type: 'storage' } },
			],
			true,
		);
		// The final pass reads the scene color with textureLoad, which takes any float format, and
		// its color grading table, a 3D texture, with a linear filter, which reads the outline mask
		// too.
		const finalEntries: GPUBindGroupLayoutEntry[] = [
			{ binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
			{
				binding: 1,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
			},
			{ binding: 9, visibility: fragment, texture: { viewDimension: '3d' } },
			{ binding: 10, visibility: fragment, sampler: {} },
			{ binding: 11, visibility: fragment, texture: {} },
			// The automatic exposure's texel, in 32-bit floats, which no device need filter.
			{ binding: 12, visibility: fragment, texture: { sampleType: 'unfilterable-float' } },
			// The built-in grading table, a 3D texture that a job worker baked.
			{ binding: 13, visibility: fragment, texture: { viewDimension: '3d' } },
			// Local exposure's atlas, which the table's sampler filters.
			{ binding: 14, visibility: fragment, texture: {} },
		];
		this.defineLayout(LAYOUT_FINAL, 'final', finalEntries);
		// The base level of bloom's chain, which the final pass's bloom build reads with a linear
		// filter, after its settings.
		this.defineLayout(LAYOUT_FINAL_BLOOM, 'final bloom', [
			...finalEntries,
			{ binding: 2, visibility: fragment, buffer: { type: 'uniform' } },
			{ binding: 3, visibility: fragment, texture: {} },
			{ binding: 8, visibility: fragment, sampler: {} },
		]);
		// A step of bloom: its settings, the texture it reads, and the linear sampler.
		this.defineLayout(LAYOUT_BLOOM, 'bloom', [
			{ binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, sampler: {} },
		]);
		// Ambient occlusion's steps read every texture with textureLoad. The depth step reads the
		// depth target as plain floats: compatibility mode reads no depth texture type with
		// textureLoad, and it does read a depth format bound as unfilterable floats.
		const aoSettings: GPUBindGroupLayoutEntry = {
			binding: 0,
			visibility: fragment,
			buffer: { type: 'uniform' },
		};
		const unfiltered = (binding: number, multisampled = false): GPUBindGroupLayoutEntry => ({
			binding,
			visibility: fragment,
			texture: { sampleType: 'unfilterable-float', multisampled },
		});
		// The moment layer's colour builds keep the frame's copy of the opaque color at binding 15,
		// which every lit build declares through the reflection code, and add the moment store at
		// the light probe grid's binding, 10. They declare no light probe grid, so that entry
		// leaves the layout: their maps' group already takes the fragment stage to the count of 16
		// without it.
		this.defineLayout(LAYOUT_MOMENT_FRAME, 'moment frame', [
			...frame.filter((entry) => entry !== probeGrid),
			{
				binding: 10,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float' },
			},
		]);
		// The moment layer's steps read their images with textureLoad, and the anti-aliasing reads
		// its lookup tables and its images with a linear sampler.
		this.defineLayout(LAYOUT_MOMENT_COMPOSITE, 'moment composite', [unfiltered(0), unfiltered(1)]);
		this.defineLayout(LAYOUT_MOMENT_DEPTH_MS, 'moment depth ms', [unfiltered(0, true)]);
		this.defineLayout(LAYOUT_MOMENT_SMAA_EDGES, 'moment smaa edges', [
			unfiltered(0),
			unfiltered(1),
		]);
		this.defineLayout(LAYOUT_MOMENT_SMAA_BLEND, 'moment smaa blend', [
			{ binding: 0, visibility: fragment, texture: {} },
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, texture: {} },
			{ binding: 3, visibility: fragment, sampler: { type: 'filtering' } },
		]);
		this.defineLayout(LAYOUT_MOMENT_SMAA_RESOLVE, 'moment smaa resolve', [
			{ binding: 0, visibility: fragment, texture: {} },
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, sampler: { type: 'filtering' } },
		]);
		this.defineLayout(LAYOUT_AO_DEPTH, 'ao depth', [aoSettings, unfiltered(1)]);
		this.defineLayout(LAYOUT_AO_DEPTH_MS, 'ao depth ms', [aoSettings, unfiltered(1, true)]);
		this.defineLayout(LAYOUT_AO, 'ao', [
			aoSettings,
			unfiltered(1),
			unfiltered(2),
			// Screen-space reflections' trace, or a blank array while they draw none: an array of
			// layers either way, so the screen texture reads the same on both paths.
			{
				binding: 3,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
		]);
		// Capsule shadows read their settings in the vertex shader too, which sizes each capsule's
		// box and places it, then the depth copy and the horizon step's target in the fragment.
		this.defineLayout(LAYOUT_CAPSULE, 'capsule shadows', [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | fragment,
				buffer: { type: 'uniform' },
			},
			unfiltered(1),
			unfiltered(2),
		]);
		// Screen-space reflections' steps read every texture with textureLoad too: a level of the
		// depth pyramid reads the level below it, and the trace ambient occlusion's depth copy and
		// the pyramid's six levels above it.
		this.defineLayout(LAYOUT_SSR_REDUCE, 'ssr reduce', [aoSettings, unfiltered(1)]);
		this.defineLayout(LAYOUT_SSR_TRACE, 'ssr trace', [
			aoSettings,
			...[1, 2, 3, 4, 5, 6, 7].map((binding) => unfiltered(binding)),
		]);
		// Screen-space bounce light's steps read ambient occlusion's depth copy, horizon step's
		// target and the depth prepass's surface term with textureLoad, and the color copy or the
		// traced light as an array of layers: the copy has one layer per surface that lets light
		// through, and both steps take the same layout.
		this.defineLayout(LAYOUT_BOUNCE, 'bounce', [
			aoSettings,
			unfiltered(1),
			unfiltered(2),
			{
				binding: 3,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
			unfiltered(4),
		]);
		// The background's values, which the sky's vertex stage reads too, a cube map and its
		// filtering sampler.
		this.defineLayout(LAYOUT_BACKGROUND, 'background', [
			{ binding: 0, visibility: GPUShaderStage.VERTEX | fragment, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: fragment, texture: { viewDimension: 'cube' } },
			{ binding: 2, visibility: fragment, sampler: {} },
		]);
		// A sky layer's values: its uniform block alone, which its template's fragment stage
		// reads.
		this.defineLayout(LAYOUT_BACKGROUND_LAYER, 'background layer', [
			{ binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
		]);
		// The volumetric cloud tier's group: the sky's own block or the physical sky's values and
		// tables, then the noise field and its sampler at the bindings that the shared cloud module
		// names.
		const cloudValues: GPUBindGroupLayoutEntry = {
			binding: 0,
			visibility: GPUShaderStage.VERTEX | fragment,
			buffer: { type: 'uniform' },
		};
		this.defineLayout(LAYOUT_CLOUDS, 'clouds', [
			cloudValues,
			{ binding: 6, visibility: fragment, texture: { viewDimension: '3d' } },
			{ binding: 7, visibility: fragment, sampler: {} },
		]);
		this.defineLayout(LAYOUT_CLOUDS_ATMOSPHERE, 'clouds atmosphere', [
			cloudValues,
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, texture: {} },
			{ binding: 3, visibility: fragment, texture: {} },
			{ binding: 4, visibility: fragment, sampler: {} },
			{ binding: 5, visibility: fragment, sampler: {} },
			{ binding: 6, visibility: fragment, texture: { viewDimension: '3d' } },
			{ binding: 7, visibility: fragment, sampler: {} },
		]);
		// The camera's cloud step's group: its block, a cloud history, which the step samples with
		// the linear sampler and the camera's draw reads with textureLoad, and the sampler. The march's
		// vertices read the block too, to stand on the pixels of its turn.
		this.defineLayout(LAYOUT_CLOUD_HISTORY, 'cloud history', [
			{ binding: 0, visibility: vertex | fragment, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, sampler: {} },
		]);
		// The highest casters of the sun's shadow map: the cascades' depths, four texels at a read, and
		// the planes around the camera's view.
		this.defineLayout(LAYOUT_SUN_REACH, 'sun reach', [
			{
				binding: 0,
				visibility: fragment,
				texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
			},
			{ binding: 1, visibility: fragment, sampler: { type: 'non-filtering' } },
			{ binding: 2, visibility: fragment, buffer: { type: 'uniform' } },
		]);
		// The physical sky's group: its values, its three tables, which it reads with a linear
		// filter, a sampler that clamps and one that repeats across the width.
		this.defineLayout(LAYOUT_ATMOSPHERE, 'atmosphere', [
			{ binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, texture: {} },
			{ binding: 3, visibility: fragment, texture: {} },
			{ binding: 4, visibility: fragment, sampler: {} },
			{ binding: 5, visibility: fragment, sampler: {} },
		]);
		// The copy of a view's image into its target reads the image with textureLoad.
		this.defineLayout(LAYOUT_VIEW_COPY, 'view copy', [unfiltered(0)]);
		// The still-camera accumulation's blend: its values, and the color it reads with textureLoad.
		this.defineLayout(LAYOUT_ACCUMULATE, 'accumulate', [
			{ binding: 0, visibility: fragment, buffer: { type: 'uniform' } },
			unfiltered(1),
		]);
		// The weighted layer's composite reads its two sums, and its depth copy a multisampled scene
		// depth, with textureLoad. The copy of the opaque color for transmission reads the scene
		// color and depth as the composite reads its sums, or with a multisampled depth.
		this.defineLayout(LAYOUT_WEIGHTED_COMPOSITE, 'weighted composite', [
			unfiltered(0),
			unfiltered(1),
		]);
		this.defineLayout(LAYOUT_WEIGHTED_DEPTH_MS, 'weighted depth ms', [unfiltered(0, true)]);
		this.defineLayout(LAYOUT_TRANSMISSION_COPY_MS, 'transmission copy ms', [
			unfiltered(0),
			unfiltered(1, true),
		]);
		// A custom effect: its block, the color it reads with a linear filter and the sampler, then
		// the scene's depth as plain floats, or a blank texture where the effect reads no depth.
		const effectEntries: GPUBindGroupLayoutEntry[] = [
			aoSettings,
			{ binding: 1, visibility: fragment, texture: {} },
			{ binding: 2, visibility: fragment, sampler: {} },
		];
		this.defineLayout(LAYOUT_EFFECT, 'effect', [...effectEntries, unfiltered(3)]);
		this.defineLayout(LAYOUT_EFFECT_DEPTH_MS, 'effect depth ms', [
			...effectEntries,
			unfiltered(3, true),
		]);
		// An effect that reads a level of bloom's chain binds the two drawn levels nearest to it after
		// its depth, which it samples with its linear sampler.
		const bloomLevels: GPUBindGroupLayoutEntry[] = [4, 5].map((binding) => ({
			binding,
			visibility: fragment,
			texture: {},
		}));
		this.defineLayout(LAYOUT_EFFECT_BLOOM, 'effect bloom', [
			...effectEntries,
			unfiltered(3),
			...bloomLevels,
		]);
		this.defineLayout(LAYOUT_EFFECT_BLOOM_DEPTH_MS, 'effect bloom depth ms', [
			...effectEntries,
			unfiltered(3, true),
			...bloomLevels,
		]);
		// Depth of field's composite: an effect's entries with the scene's depth, then the blurred
		// image, which it reads with the linear sampler.
		const blurred: GPUBindGroupLayoutEntry = { binding: 4, visibility: fragment, texture: {} };
		this.defineLayout(LAYOUT_DOF_COMPOSITE, 'dof', [...effectEntries, unfiltered(3), blurred]);
		this.defineLayout(LAYOUT_DOF_COMPOSITE_MS, 'dof ms', [
			...effectEntries,
			unfiltered(3, true),
			blurred,
		]);
		// Temporal anti-aliasing's resolve: its block, the scene's color, depth and motion, each
		// read with textureLoad, the two histories, which it samples with the linear sampler, and
		// the sampler at binding 6. The multisampled build reads the scene depth's samples.
		const taa = (depthMultisampled: boolean): GPUBindGroupLayoutEntry[] => [
			aoSettings,
			unfiltered(1),
			unfiltered(2, depthMultisampled),
			unfiltered(3),
			{ binding: 4, visibility: fragment, texture: {} },
			{ binding: 5, visibility: fragment, texture: {} },
			{ binding: 6, visibility: fragment, sampler: {} },
			{ binding: 7, visibility: fragment, texture: {} },
		];
		this.defineLayout(LAYOUT_TAA, 'taa', taa(false));
		this.defineLayout(LAYOUT_TAA_MS, 'taa ms', taa(true));
		// The subsurface blur's steps read every texture with textureLoad: the across step the skin
		// pass's light, and the down step that, the across step's light, the scene color and the
		// scene's depth as plain floats.
		this.defineLayout(LAYOUT_SUBSURFACE_BLUR, 'subsurface blur', [aoSettings, unfiltered(1)]);
		const composite = [aoSettings, unfiltered(1), unfiltered(2), unfiltered(3)];
		this.defineLayout(LAYOUT_SUBSURFACE_COMPOSITE, 'subsurface composite', [
			...composite,
			unfiltered(4),
		]);
		this.defineLayout(LAYOUT_SUBSURFACE_COMPOSITE_MS, 'subsurface composite ms', [
			...composite,
			unfiltered(4, true),
		]);
		// The final pass with custom effects folded into it: the pass's own entries, then every
		// effect's block and the scene's depth, which the effects read as a group does. The effects
		// sample the scene color with a linear filter, so it binds as a filterable float texture:
		// effects run on the HDR path, whose color formats filter.
		const foldEntries: GPUBindGroupLayoutEntry[] = [
			...finalEntries.map((entry) =>
				entry.binding === 1 ? { binding: 1, visibility: fragment, texture: {} } : entry,
			),
			{ binding: 4, visibility: fragment, buffer: { type: 'uniform' } },
		];
		this.defineLayout(LAYOUT_FINAL_EFFECTS, 'final effects', [...foldEntries, unfiltered(5)]);
		this.defineLayout(LAYOUT_FINAL_EFFECTS_DEPTH_MS, 'final effects depth ms', [
			...foldEntries,
			unfiltered(5, true),
		]);
		// A particle system's values, then the block of the view that draws, at a dynamic offset,
		// then the wind field that its vertex shader samples; then the view's copy of its opaque
		// depth, which soft particles read with textureLoad.
		const vertexAndFragment = GPUShaderStage.VERTEX | fragment;
		this.defineLayout(LAYOUT_PARTICLE, 'particle', [
			{ binding: 0, visibility: vertexAndFragment, buffer: { type: 'uniform' } },
			{
				binding: 1,
				visibility: vertexAndFragment,
				buffer: { type: 'uniform', hasDynamicOffset: true },
			},
			{
				binding: 2,
				visibility: GPUShaderStage.VERTEX,
				texture: { sampleType: 'float', viewDimension: '2d-array' },
			},
			{ binding: 3, visibility: GPUShaderStage.VERTEX, sampler: { type: 'filtering' } },
		]);
		this.defineLayout(LAYOUT_PARTICLE_SCENE_DEPTH, 'particle scene depth', [unfiltered(0)]);
		// The frame group of the lit particles, whose vertex shader reads what lights a surface: the
		// light tables with the clouds' shade, the shadow map with its settings, and the probe grid,
		// at the bindings of the surfaces' frame group. A layout of its own keeps those textures out
		// of every other pipeline's vertex stage.
		const { VERTEX } = GPUShaderStage;
		this.defineLayout(
			LAYOUT_PARTICLE_FRAME,
			'particle frame',
			[
				{ binding: 0, visibility: vertexAndFragment, buffer: { type: 'uniform' } },
				{ binding: 3, visibility: VERTEX, texture: { viewDimension: '2d-array' } },
				{
					binding: 4,
					visibility: VERTEX,
					texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
				},
				{ binding: 6, visibility: VERTEX, buffer: { type: 'uniform' } },
				{ binding: 10, visibility: VERTEX, texture: { viewDimension: '3d' } },
				{ binding: 13, visibility: VERTEX, sampler: {} },
				{ binding: 14, visibility: VERTEX, sampler: { type: 'non-filtering' } },
			],
			true,
		);
		// The copy of the opaque depth for soft particles reads a multisampled depth's first sample;
		// the one-sample copy binds as a view's copy does.
		this.defineLayout(LAYOUT_PARTICLE_DEPTH_MS, 'particle depth ms', [unfiltered(0, true)]);
		for (const [id, label, shader, layout] of [
			[TEMPLATE_PARTICLE_DEPTH, 'particle depth', shaders.particle_depth, LAYOUT_VIEW_COPY],
			[
				TEMPLATE_PARTICLE_DEPTH_MS,
				'particle depth ms',
				shaders.particle_depth_ms,
				LAYOUT_PARTICLE_DEPTH_MS,
			],
		] as const)
			this.defineTemplate(id, {
				label,
				shader,
				pipeline: 'main',
				layouts: [layout],
				vertexBuffers: [],
			});
		for (const [id, label, shader, kind] of [
			[TEMPLATE_PARTICLE, 'particles', shaders.particle, ''],
			[TEMPLATE_PARTICLE_MAP, 'particles map', shaders.particle_map, 'map'],
			[TEMPLATE_PARTICLE_LIT, 'lit particles', shaders.particle_lit, 'lit'],
			[TEMPLATE_PARTICLE_LIT_MAP, 'lit particles map', shaders.particle_lit_map, 'lit map'],
			[TEMPLATE_PARTICLE_STRIP, 'particle strip', shaders.particle_strip, 'strip'],
			[TEMPLATE_PARTICLE_STRIP_LIT, 'lit strip', shaders.particle_strip_lit, 'lit strip'],
		] as const) {
			const map = kind.includes('map');
			const frameLayout = kind.includes('lit') ? LAYOUT_PARTICLE_FRAME : LAYOUT_FRAME;
			const layouts = [frameLayout, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH];
			this.defineTemplate(id, {
				label,
				shader,
				pipeline: 'main',
				layouts: map ? [...layouts, LAYOUT_TEXTURES] : layouts,
				vertexBuffers: kind.includes('strip') ? [...STRIP_RECORDS] : [PARTICLE_RECORDS],
				skipsRefused: true,
			});
		}
		for (const [id, label, shader, meshLocations, layouts] of [
			[TEMPLATE_INSTANCED_LIT, 'lit', shaders.lit, [0, 1], [LAYOUT_FRAME]],
			[TEMPLATE_INSTANCED_LIT_LOOKUP, 'lit lookup', shaders.lit, [0, 1], [LAYOUT_FRAME]],
			[TEMPLATE_INSTANCED_UNLIT, 'unlit', shaders.unlit, [0], [LAYOUT_FRAME]],
			[TEMPLATE_INSTANCED_TEXCOORDS, 'texcoords', shaders.texcoords, [0, 2], [LAYOUT_FRAME]],
			[
				TEMPLATE_INSTANCED_UNLIT_MAP,
				'unlit map',
				shaders.unlit_map,
				[0, 2, 3],
				[LAYOUT_FRAME, LAYOUT_TEXTURES],
			],
			[
				TEMPLATE_INSTANCED_STANDARD_MAPS,
				'standard maps',
				shaders.standard_maps,
				[0, 1, 2, 3],
				[LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
			],
			[
				TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
				'standard maps lookup',
				shaders.standard_maps,
				[0, 1, 2, 3],
				[LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
			],
			[TEMPLATE_SHADOW_DEPTH, 'shadow depth', shaders.shadow_depth, [0, 1], [LAYOUT_DEPTH]],
			[TEMPLATE_SHADOW_CUTOUT, 'shadow cutout', shaders.shadow_cutout, [0, 1], [LAYOUT_DEPTH]],
			[
				TEMPLATE_SHADOW_CUTOUT_MAP,
				'shadow cutout map',
				shaders.shadow_cutout_map,
				[0, 1, 2, 3],
				[LAYOUT_DEPTH, LAYOUT_TEXTURES],
			],
			[TEMPLATE_SHADOW_TINT, 'shadow tint', shaders.shadow_tint, [0, 1], [LAYOUT_DEPTH]],
			[
				TEMPLATE_SHADOW_TINT_CUTOUT,
				'shadow tint cutout',
				shaders.shadow_tint_cutout,
				[0, 1],
				[LAYOUT_DEPTH],
			],
			[
				TEMPLATE_SHADOW_TINT_CUTOUT_MAP,
				'shadow tint cutout map',
				shaders.shadow_tint_cutout_map,
				[0, 1, 2, 3],
				[LAYOUT_DEPTH, LAYOUT_TEXTURES],
			],
			[TEMPLATE_OUTLINE_MASK, 'outline mask', shaders.outline_mask, [0, 1], [LAYOUT_DEPTH]],
			[TEMPLATE_TONE_MASK, 'tone mask', shaders.tone_mask, [0, 1], [LAYOUT_DEPTH]],
			[TEMPLATE_SUBSURFACE, 'subsurface', shaders.subsurface, [0, 1], [LAYOUT_FRAME]],
			[
				TEMPLATE_SUBSURFACE_MAPS,
				'subsurface maps',
				shaders.subsurface_maps,
				[0, 1, 2, 3],
				[LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
			],
			[TEMPLATE_PICK, 'pick', shaders.pick, [0], [LAYOUT_FRAME]],
			[
				TEMPLATE_PICK_MAPS,
				'pick maps',
				shaders.pick_maps,
				[0, 2, 3],
				[LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
			],
			[
				TEMPLATE_PICK_TEXTURE_MAPS,
				'pick texture maps',
				shaders.pick_texture_maps,
				[0, 2, 3],
				[LAYOUT_FRAME, LAYOUT_TEXTURES],
			],
			[TEMPLATE_SPRITE, 'sprite', shaders.sprite, [0, 2], [LAYOUT_FRAME]],
			[TEMPLATE_MOMENT_LIT, 'moment lit', shaders.moment_lit, [0, 1], [LAYOUT_MOMENT_FRAME]],
			[
				TEMPLATE_MOMENT_STANDARD_MAPS,
				'moment standard maps',
				shaders.moment_standard_maps,
				[0, 1, 2, 3],
				[LAYOUT_MOMENT_FRAME, LAYOUT_MATERIAL_MAPS],
			],
			[TEMPLATE_MOMENT_UNLIT, 'moment unlit', shaders.moment_unlit, [0], [LAYOUT_MOMENT_FRAME]],
			[
				TEMPLATE_MOMENT_UNLIT_MAP,
				'moment unlit map',
				shaders.moment_unlit_map,
				[0, 2, 3],
				[LAYOUT_MOMENT_FRAME, LAYOUT_TEXTURES],
			],
			[
				TEMPLATE_MOMENT_SPRITE,
				'moment sprite',
				shaders.moment_sprite,
				[0, 2],
				[LAYOUT_MOMENT_FRAME],
			],
			[
				TEMPLATE_MOMENT_SPRITE_MAP,
				'moment sprite map',
				shaders.moment_sprite_map,
				[0, 2],
				[LAYOUT_MOMENT_FRAME, LAYOUT_TEXTURES],
			],
			[TEMPLATE_LINE, 'line', shaders.line, [0], [LAYOUT_FRAME]],
			[TEMPLATE_LINE_LIT, 'lit line', shaders.line_lit, [0], [LAYOUT_FRAME]],
			[
				TEMPLATE_SPRITE_MAP,
				'sprite map',
				shaders.sprite_map,
				[0, 2],
				[LAYOUT_FRAME, LAYOUT_TEXTURES],
			],
		] as const) {
			this.defineTemplate(id, {
				label: `mesh ${label}`,
				shader,
				pipeline: 'main',
				scatters:
					id === TEMPLATE_INSTANCED_LIT_LOOKUP || id === TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
				layouts,
				meshLocations,
				vertexBuffers: INSTANCE_BUFFERS,
				ownPrepass: id === TEMPLATE_SPRITE || id === TEMPLATE_SPRITE_MAP,
				prepassMaskEntry: MASK_ENTRY_PREPASS_TEMPLATES.has(id),
				depthFragment: id === TEMPLATE_SHADOW_CUTOUT || id === TEMPLATE_SHADOW_CUTOUT_MAP,
			});
		}
		// Decals: their frame group, the maps' where the build samples them, then the scene's depth,
		// which the builds that read a multisampled depth bind through a layout of their own. They
		// read the position of the box's corners alone.
		this.defineLayout(LAYOUT_DECAL_DEPTH, 'decal depth', [unfiltered(0)]);
		this.defineLayout(LAYOUT_DECAL_DEPTH_MS, 'decal depth ms', [unfiltered(0, true)]);
		// A custom material that reads the scene's depth binds the copy of the camera's opaque
		// depth after the maps' group, or after the frame's when it has no textures. The copy is
		// one sample whatever the scene's antialiasing, so it needs no multisampled layout.
		this.defineLayout(LAYOUT_MATERIAL_SCENE, 'material scene depth', [unfiltered(0)]);
		for (const [id, label, shader, maps] of [
			[TEMPLATE_DECAL, 'decal', shaders.decal, []],
			[TEMPLATE_DECAL_MAPS, 'decal maps', shaders.decal_maps, [LAYOUT_MATERIAL_MAPS]],
		] as const) {
			this.defineTemplate(id, {
				label: `mesh ${label}`,
				shader,
				pipeline: 'main',
				layouts: [LAYOUT_DECAL_FRAME, ...maps, LAYOUT_DECAL_DEPTH],
				multisampledLayouts: [LAYOUT_DECAL_FRAME, ...maps, LAYOUT_DECAL_DEPTH_MS],
				meshLocations: [0],
				vertexBuffers: INSTANCE_BUFFERS,
			});
		}
		// GPU picking's resolve: one triangle over the render size that copies the id target that
		// the device resolved, at group 0 of a view copy's layout.
		this.defineTemplate(TEMPLATE_PICK_RESOLVE, {
			label: 'pick resolve',
			shader: shaders.pick_resolve,
			pipeline: 'main',
			layouts: [LAYOUT_VIEW_COPY],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_FINAL, {
			label: 'final',
			shader: shaders.final,
			pipeline: 'main',
			layouts: [LAYOUT_FINAL],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_FINAL_BLOOM, {
			label: 'final bloom',
			shader: shaders.final,
			pipeline: 'main',
			layouts: [LAYOUT_FINAL_BLOOM],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_BLOOM, {
			label: 'bloom',
			shader: shaders.bloom,
			pipeline: 'main',
			layouts: [LAYOUT_BLOOM],
			vertexBuffers: [],
		});
		for (const [id, label, shader, pipeline, layout] of [
			[TEMPLATE_AO_DEPTH, 'ao depth', shaders.ao, 'depth', LAYOUT_AO_DEPTH],
			[TEMPLATE_AO_DEPTH_MS, 'ao depth ms', shaders.ao_ms, 'depth', LAYOUT_AO_DEPTH_MS],
			[TEMPLATE_AO, 'ao horizon', shaders.ao, 'horizon', LAYOUT_AO],
			[TEMPLATE_AO_DENOISE, 'ao denoise', shaders.ao, 'denoise', LAYOUT_AO],
			[TEMPLATE_SSR_REDUCE, 'ssr reduce', shaders.ssr_reduce, 'reduce', LAYOUT_SSR_REDUCE],
			[TEMPLATE_SSR_TRACE, 'ssr trace', shaders.ssr, 'trace', LAYOUT_SSR_TRACE],
			[TEMPLATE_BOUNCE_TRACE, 'bounce trace', shaders.bounce, 'trace', LAYOUT_BOUNCE],
			[TEMPLATE_BOUNCE_DENOISE, 'bounce denoise', shaders.bounce, 'denoise', LAYOUT_BOUNCE],
			[TEMPLATE_BOUNCE_MEASURE, 'bounce measure', shaders.bounce, 'measure', LAYOUT_BOUNCE],
			[TEMPLATE_BOUNCE_ESTIMATE, 'bounce estimate', shaders.bounce, 'estimate', LAYOUT_BOUNCE],
			[
				TEMPLATE_EXPOSURE_LUMINANCE,
				'exposure cells',
				shaders.exposure,
				'downsample',
				LAYOUT_EFFECT,
			],
			[TEMPLATE_EXPOSURE_ADAPT, 'exposure adapt', shaders.exposure, 'adapt', LAYOUT_EFFECT],
			[
				TEMPLATE_LOCAL_EXPOSURE_LIGHT,
				'local exposure light',
				shaders.local_exposure,
				'light',
				LAYOUT_EFFECT,
			],
			[
				TEMPLATE_LOCAL_EXPOSURE_GRID,
				'local exposure grid',
				shaders.local_exposure,
				'grid',
				LAYOUT_EFFECT,
			],
			[
				TEMPLATE_LOCAL_EXPOSURE_ATLAS,
				'local exposure atlas',
				shaders.local_exposure,
				'atlas',
				LAYOUT_EFFECT,
			],
			[TEMPLATE_DOF_SETUP, 'dof setup', shaders.dof, 'setup', LAYOUT_EFFECT],
			[TEMPLATE_DOF_SETUP_MS, 'dof setup ms', shaders.dof_ms, 'setup', LAYOUT_EFFECT_DEPTH_MS],
			[TEMPLATE_DOF_BLUR, 'dof gather', shaders.dof, 'gather', LAYOUT_BLOOM],
			[TEMPLATE_DOF_FILTER, 'dof tent', shaders.dof, 'tent', LAYOUT_BLOOM],
			[TEMPLATE_DOF_COMPOSITE, 'dof composite', shaders.dof, 'composite', LAYOUT_DOF_COMPOSITE],
			[
				TEMPLATE_DOF_COMPOSITE_MS,
				'dof composite ms',
				shaders.dof_ms,
				'composite',
				LAYOUT_DOF_COMPOSITE_MS,
			],
			[
				TEMPLATE_MOTION_BLUR_SETUP,
				'motion blur setup',
				shaders.motion_blur,
				'setup',
				LAYOUT_EFFECT,
			],
			[
				TEMPLATE_MOTION_BLUR_SETUP_MS,
				'motion blur setup ms',
				shaders.motion_blur_ms,
				'setup',
				LAYOUT_EFFECT_DEPTH_MS,
			],
			[
				TEMPLATE_MOTION_BLUR_LONGEST,
				'motion blur longest',
				shaders.motion_blur,
				'longest',
				LAYOUT_BLOOM,
			],
			[
				TEMPLATE_MOTION_BLUR_SPREAD,
				'motion blur spread',
				shaders.motion_blur,
				'spread',
				LAYOUT_BLOOM,
			],
			[
				TEMPLATE_MOTION_BLUR_GATHER,
				'motion blur gather',
				shaders.motion_blur,
				'gather',
				LAYOUT_DOF_COMPOSITE,
			],
			[
				TEMPLATE_SUBSURFACE_BLUR,
				'subsurface across',
				shaders.subsurface_blur,
				'across',
				LAYOUT_SUBSURFACE_BLUR,
			],
			[
				TEMPLATE_SUBSURFACE_COMPOSITE,
				'subsurface down',
				shaders.subsurface_blur,
				'down',
				LAYOUT_SUBSURFACE_COMPOSITE,
			],
			[
				TEMPLATE_SUBSURFACE_COMPOSITE_MS,
				'subsurface down ms',
				shaders.subsurface_blur_ms,
				'down',
				LAYOUT_SUBSURFACE_COMPOSITE_MS,
			],
			// The volumetric fog's block step and sum bind as steps of bloom, and its apply step as
			// depth of field's composite, with the summed grid in place of the blurred image.
			[TEMPLATE_FOG_BLOCK, 'fog block', shaders.fog_volume, 'block', LAYOUT_BLOOM],
			[TEMPLATE_FOG_SUM, 'fog sum', shaders.fog_volume, 'sum', LAYOUT_BLOOM],
			[TEMPLATE_FOG_APPLY, 'fog apply', shaders.fog_volume, 'apply', LAYOUT_DOF_COMPOSITE],
			[
				TEMPLATE_FOG_APPLY_MS,
				'fog apply ms',
				shaders.fog_volume_ms,
				'apply',
				LAYOUT_DOF_COMPOSITE_MS,
			],
		] as const) {
			this.defineTemplate(id, { label, shader, pipeline, layouts: [layout], vertexBuffers: [] });
		}
		// Capsule shadows draw one box around each capsule's reach, from the capsule's own record.
		this.defineTemplate(TEMPLATE_CAPSULE, {
			label: 'capsule shadows',
			shader: shaders.capsule,
			pipeline: 'main',
			layouts: [LAYOUT_CAPSULE],
			vertexBuffers: [CAPSULE_RECORDS],
		});
		// The volumetric fog's light step reads the camera's frame group, as the background does,
		// then its own settings, the last frame's grid and a sampler, as a step of bloom does.
		this.defineTemplate(TEMPLATE_FOG_LIGHT, {
			label: 'fog light',
			shader: shaders.fog_light,
			pipeline: 'light',
			layouts: [LAYOUT_FRAME, LAYOUT_BLOOM],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_VIEW_COPY, {
			label: 'view copy',
			shader: shaders.view_copy,
			pipeline: 'main',
			layouts: [LAYOUT_VIEW_COPY],
			vertexBuffers: [],
		});
		// Temporal anti-aliasing's resolve binds the scene's color, depth and motion and both
		// histories; its copy binds as the copy of a view's image does.
		this.defineTemplate(TEMPLATE_TAA_RESOLVE, {
			label: 'taa resolve',
			shader: shaders.taa,
			pipeline: 'resolve',
			layouts: [LAYOUT_TAA],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_TAA_RESOLVE_MS, {
			label: 'taa resolve ms',
			shader: shaders.taa_ms,
			pipeline: 'resolve',
			layouts: [LAYOUT_TAA_MS],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_UPSCALE_CONVERT, {
			label: 'upscale convert',
			shader: shaders.upscale,
			pipeline: 'convert',
			layouts: [LAYOUT_TAA],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_UPSCALE_TEMPORAL, {
			label: 'upscale',
			shader: shaders.upscale,
			pipeline: 'upscale',
			layouts: [LAYOUT_TAA],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_TAA_COPY, {
			label: 'taa copy',
			shader: shaders.taa_copy,
			pipeline: 'main',
			layouts: [LAYOUT_VIEW_COPY],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_ACCUMULATE, {
			label: 'accumulate',
			shader: shaders.accumulate,
			pipeline: 'main',
			layouts: [LAYOUT_ACCUMULATE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_TRANSMISSION_COPY, {
			label: 'transmission copy',
			shader: shaders.transmission_copy,
			pipeline: 'main',
			layouts: [LAYOUT_WEIGHTED_COMPOSITE],
			multisampledLayouts: [LAYOUT_TRANSMISSION_COPY_MS],
			vertexBuffers: [],
		});
		// The transparency layers' composites read the camera's frame group, whose output settings
		// their 8-bit builds apply, then their own sums.
		this.defineTemplate(TEMPLATE_WEIGHTED_COMPOSITE, {
			label: 'weighted composite',
			shader: shaders.weighted_composite,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_WEIGHTED_COMPOSITE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_MOMENT_COMPOSITE, {
			label: 'moment composite',
			shader: shaders.moment_composite,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_MOMENT_COMPOSITE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_MOMENT_DEPTH, {
			label: 'moment depth',
			shader: shaders.moment_depth,
			pipeline: 'main',
			layouts: [LAYOUT_MOMENT_DEPTH_MS],
			vertexBuffers: [],
			depthFragment: true,
		});
		this.defineTemplate(TEMPLATE_MOMENT_SMAA_EDGES, {
			label: 'moment smaa edges',
			shader: shaders.moment_smaa_edges,
			pipeline: 'main',
			layouts: [LAYOUT_MOMENT_SMAA_EDGES],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_MOMENT_SMAA_BLEND, {
			label: 'moment smaa blend',
			shader: shaders.moment_smaa_blend,
			pipeline: 'main',
			layouts: [LAYOUT_MOMENT_SMAA_BLEND],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_MOMENT_SMAA_RESOLVE, {
			label: 'moment smaa resolve',
			shader: shaders.moment_smaa_resolve,
			pipeline: 'main',
			layouts: [LAYOUT_MOMENT_SMAA_RESOLVE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_WEIGHTED_DEPTH, {
			label: 'weighted depth',
			shader: shaders.weighted_depth,
			pipeline: 'main',
			layouts: [LAYOUT_WEIGHTED_DEPTH_MS],
			vertexBuffers: [],
			depthFragment: true,
		});
		// The one-sample layer's composite reads the layer one texel per pixel, as a view's copy
		// reads its image, and its depth copy reads a multisampled scene depth, as the weighted
		// layer's does.
		this.defineTemplate(TEMPLATE_SINGLE_COMPOSITE, {
			label: 'one-sample composite',
			shader: shaders.single_composite,
			pipeline: 'main',
			layouts: [LAYOUT_VIEW_COPY],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_SINGLE_DEPTH, {
			label: 'one-sample depth',
			shader: shaders.single_depth,
			pipeline: 'main',
			layouts: [LAYOUT_WEIGHTED_DEPTH_MS],
			vertexBuffers: [],
			depthFragment: true,
		});
		this.defineTemplate(TEMPLATE_BACKGROUND, {
			label: 'background',
			shader: shaders.background,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND, LAYOUT_TEXTURES],
			vertexBuffers: [],
		});
		for (const [id, label, shader] of [
			[TEMPLATE_BACKGROUND_CUBE, 'background cube', shaders.background_cube],
			[TEMPLATE_BACKGROUND_SKY, 'background sky', shaders.sky],
		] as const) {
			this.defineTemplate(id, {
				label,
				shader,
				pipeline: 'main',
				layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND],
				vertexBuffers: [],
			});
		}
		// The motion of moving objects: the last frame's matrices after each instance's copy, and the
		// last frame's place of each vertex in slot 2. Masked builds read the texture coordinates and
		// the base color map, whose group, or a blank one's, every build binds.
		this.defineTemplate(TEMPLATE_MOTION, {
			label: 'mesh motion',
			shader: shaders.motion,
			pipeline: 'main',
			layouts: [LAYOUT_MOTION_FRAME, LAYOUT_TEXTURES],
			meshLocations: [0],
			maskLocations: [2, 3],
			vertexBuffers: MOTION_INSTANCE_BUFFERS,
			lastVertices: true,
		});
		this.defineTemplate(TEMPLATE_SKY_TABLE, {
			label: 'sky tables',
			shader: shaders.sky_tables,
			pipeline: 'main',
			layouts: [LAYOUT_ATMOSPHERE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_CLOUD_SHADOW_LAYERS, {
			label: 'cloud shadow map',
			shader: shaders.cloud_shadow,
			pipeline: 'main',
			layouts: [LAYOUT_BACKGROUND_LAYER, LAYOUT_CLOUDS_ATMOSPHERE],
			vertexBuffers: [],
		});
		// What the layered clouds store: the shapes of their towers, and their light, whose shader
		// keeps its bindings in group 1 as the clouds' own draw does.
		this.defineTemplate(TEMPLATE_CLOUD_BUBBLES, {
			label: 'cloud towers',
			shader: shaders.cloud_bubbles,
			pipeline: 'main',
			layouts: [],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_CLOUD_LIGHT, {
			label: 'cloud light',
			shader: shaders.cloud_light,
			pipeline: 'main',
			layouts: [LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUDS_ATMOSPHERE],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_SUN_REACH, {
			label: 'sun reach',
			shader: shaders.sun_reach,
			pipeline: 'main',
			layouts: [LAYOUT_SUN_REACH],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_BACKGROUND_ATMOSPHERE, {
			label: 'background atmosphere',
			shader: shaders.sky_physical,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_ATMOSPHERE],
			vertexBuffers: [],
		});
		// The physical sky with a star map, which stands where the clouds' group holds their noise.
		this.defineTemplate(TEMPLATE_BACKGROUND_ATMOSPHERE_STARS, {
			label: 'background atmosphere stars',
			shader: shaders.sky_stars,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
			vertexBuffers: [],
		});
		// The volumetric cloud tier: the same box, blended over the sky, whose own group adds the
		// noise field that the renderer makes at the tier's first use.
		this.defineTemplate(TEMPLATE_BACKGROUND_CLOUDS, {
			label: 'background clouds',
			shader: shaders.sky_volume,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS],
			vertexBuffers: [],
		});
		this.defineTemplate(TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE, {
			label: 'background clouds atmosphere',
			shader: shaders.sky_volume_physical,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
			vertexBuffers: [],
		});
		// The physical sky's layered clouds: the same groups, from a shader of their own.
		this.defineTemplate(TEMPLATE_BACKGROUND_CLOUD_LAYERS, {
			label: 'background cloud layers',
			shader: shaders.sky_volume_layers,
			pipeline: 'main',
			layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
			vertexBuffers: [],
		});
		// The camera's cloud step marches each pixel over the history target and blends the march
		// into its history; in a round of turns another shader first moves the history at every
		// pixel. The camera's draw over the sky then reads the history in place of a march. All
		// bind the cloud draw's groups and the step's own.
		for (const [id, label, shader, pipeline, clouds] of [
			[TEMPLATE_CLOUD_MARCH, 'cloud march', shaders.sky_volume, 'accumulate', LAYOUT_CLOUDS],
			[TEMPLATE_CLOUD_KEPT, 'cloud kept', shaders.sky_volume, 'kept', LAYOUT_CLOUDS],
			[
				TEMPLATE_CLOUD_KEPT_ATMOSPHERE,
				'cloud kept atmosphere',
				shaders.sky_volume_physical,
				'kept',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
			[
				TEMPLATE_CLOUD_KEPT_LAYERS,
				'cloud kept layers',
				shaders.sky_volume_layers,
				'kept',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
			[
				TEMPLATE_CLOUD_MARCH_ATMOSPHERE,
				'cloud march atmosphere',
				shaders.sky_volume_physical,
				'accumulate',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
			[
				TEMPLATE_BACKGROUND_CLOUDS_HISTORY,
				'background clouds history',
				shaders.sky_volume,
				'composite',
				LAYOUT_CLOUDS,
			],
			[
				TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE_HISTORY,
				'background clouds atmosphere history',
				shaders.sky_volume_physical,
				'composite',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
			[
				TEMPLATE_CLOUD_MARCH_LAYERS,
				'cloud march layers',
				shaders.sky_volume_layers,
				'accumulate',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
			[
				TEMPLATE_BACKGROUND_CLOUD_LAYERS_HISTORY,
				'background cloud layers history',
				shaders.sky_volume_layers,
				'composite',
				LAYOUT_CLOUDS_ATMOSPHERE,
			],
		] as const) {
			this.defineTemplate(id, {
				label,
				shader,
				pipeline,
				layouts: [LAYOUT_FRAME, clouds, LAYOUT_CLOUD_HISTORY],
				vertexBuffers: [],
			});
		}
		if (DEV) {
			this.defineTemplate(TEMPLATE_MOTION_VIEW, {
				label: 'motion view',
				shader: debugShader('wgsl', 'motion_view'),
				pipeline: 'main',
				layouts: [LAYOUT_EFFECT],
				multisampledLayouts: [LAYOUT_EFFECT_DEPTH_MS],
				vertexBuffers: [],
			});
			this.defineTemplate(TEMPLATE_DEBUG_LINES, {
				label: 'debug lines',
				shader: debugShader('wgsl', 'debug_lines'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME],
				vertexBuffers: [LINE_VERTICES],
			});
			this.defineTemplate(TEMPLATE_DEBUG_VIEW, {
				label: 'mesh debug view',
				shader: debugShader('wgsl', 'debug_view'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME],
				meshLocations: [0, 1],
				vertexBuffers: INSTANCE_BUFFERS,
			});
			// The light-map views: the marker of a material that draws no light map, and the views
			// of one that does, which read its maps and texture coordinates as the maps template does.
			this.defineTemplate(TEMPLATE_LIGHT_MAP_VIEW, {
				label: 'light map view marker',
				shader: debugShader('wgsl', 'light_map_view'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME],
				meshLocations: [0, 1],
				vertexBuffers: INSTANCE_BUFFERS,
			});
			this.defineTemplate(TEMPLATE_LIGHT_MAP_VIEW_MAPS, {
				label: 'light map view',
				shader: debugShader('wgsl', 'light_map_view_maps'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
				meshLocations: [0, 1, 2, 3],
				vertexBuffers: INSTANCE_BUFFERS,
			});
			// The lit channels: the standard material's own shading, with the frame's channel drawn
			// in place of the color. The maps build binds the material's maps as the standard
			// material's maps template does.
			this.defineTemplate(TEMPLATE_DEBUG_LIT_CHANNEL, {
				label: 'lit channel',
				shader: debugShader('wgsl', 'debug_lit_channel'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME],
				meshLocations: [0, 1],
				vertexBuffers: INSTANCE_BUFFERS,
			});
			this.defineTemplate(TEMPLATE_DEBUG_LIT_CHANNEL_MAPS, {
				label: 'lit channel maps',
				shader: debugShader('wgsl', 'debug_lit_channel_maps'),
				pipeline: 'main',
				layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
				meshLocations: [0, 1, 2, 3],
				vertexBuffers: INSTANCE_BUFFERS,
			});
		}
		this.cullLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout(LAYOUT_CULL)] });
		this.cull = variantFor(shaders.cull, 0, 'wgsl')?.wgsl ?? undefined;
		this.occlusion = shaders.cull_occlusion;
		this.cullMotion = shaders.cull_motion;
		this.pyramid = shaders.pyramid;
		this.pyramidLayout = device.createPipelineLayout({
			bindGroupLayouts: [this.layout(LAYOUT_DEPTH_PYRAMID)],
		});
		this.featureRows = shaders.feature_rows;
		this.cluster = (shaders as unknown as Record<string, ShaderVariants | undefined>).cluster_cull;
		this.clusterLayout = device.createPipelineLayout({
			bindGroupLayouts: [this.layout(LAYOUT_CLUSTER_CULL)],
		});
		this.lightLayout = device.createPipelineLayout({
			bindGroupLayouts: [this.layout(LAYOUT_LIGHT_CLUSTERS)],
		});
		this.lightClusters = variantFor(shaders.light_clusters, 0, 'wgsl')?.wgsl ?? undefined;
		this.lightDepth = variantFor(shaders.light_depth, 0, 'wgsl')?.wgsl ?? undefined;
		this.lightDepthMs = variantFor(shaders.light_depth_ms, 0, 'wgsl')?.wgsl ?? undefined;
		this.lightDepthLayout = device.createPipelineLayout({
			bindGroupLayouts: [this.layout(LAYOUT_LIGHT_DEPTH)],
		});
		this.lightDepthMsLayout = device.createPipelineLayout({
			bindGroupLayouts: [this.layout(LAYOUT_LIGHT_DEPTH_MS)],
		});
		this.skinLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout(LAYOUT_SKIN)] });
		this.skin = shaders.skin;
		this.exposureHistogram = shaders.exposure_histogram;
		// The histogram steps' group: their settings, the color they meter with a linear filter,
		// the histogram and the stored exposure, and the exposure's texel that they write. It is
		// made at its first use.
		this.defineLayout(
			LAYOUT_EXPOSURE,
			'exposure',
			[
				{ binding: 0, visibility: compute, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: compute, texture: {} },
				{ binding: 2, visibility: compute, sampler: {} },
				{ binding: 3, visibility: compute, buffer: { type: 'storage' } },
				{ binding: 4, visibility: compute, buffer: { type: 'storage' } },
				{
					binding: 5,
					visibility: compute,
					storageTexture: { access: 'write-only', format: 'rgba32float' },
				},
			],
			true,
		);
		this.mipmap = variantFor(shaders.mipmap, 0, 'wgsl')?.wgsl ?? undefined;
	}

	/**
	 * Adds a bind group layout under an id that no other layout has. With `onFirstUse`, the layout
	 * is made only when a pipeline or a bind group first needs it, for a layout that some devices
	 * cannot make.
	 */
	defineLayout(
		id: number,
		label: string,
		entries: GPUBindGroupLayoutEntry[],
		onFirstUse = false,
	): void {
		if (this.layouts[id] || this.laterLayouts[id])
			throw new Error(`bind group layout ${id} already exists`);
		if (onFirstUse) this.laterLayouts[id] = { label, entries };
		else this.layouts[id] = this.device.createBindGroupLayout({ label, entries });
	}

	/**
	 * Adds a template of the sketch's compiled WGSL. A custom material's is the standard material's
	 * template with the material's WGSL, in the shader variants that the plugin built, which also
	 * read the first texture coordinates. A material with textures binds them in the slots of the
	 * maps' layout. A custom effect's draws one triangle with the effect's layout, and its own
	 * textures in a second group of the maps' layout, and a group of joined effects draws as an
	 * effect without textures does. A custom tone curve's binds as the final pass or its bloom build does,
	 * and the final pass with effects folded into it binds their buffer and the depth too.
	 */
	defineCustom(id: number, shader: CustomShader): void {
		const { kind } = shader;
		if (kind === 'compute') {
			this.computeTemplates.set(id, { shader: shader.variants });
			return;
		}
		// A sky layer's build of the sky map's shader draws no pipeline of the scene: the map's
		// generator builds its pipelines, so the template needs nothing here.
		if (kind === 'skyLayerMap') return;
		// A sky layer draws the template's box around the camera, with the frame's group and its
		// own values in the background layer's group.
		if (kind === 'skyLayer') {
			this.defineTemplate(id, {
				label: `sky layer ${id}`,
				shader: shader.variants,
				pipeline: 'main',
				layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND_LAYER],
				vertexBuffers: [],
			});
			return;
		}
		if (kind !== undefined) {
			const effect = kind === 'effect' || kind === 'effectGroup';
			const [layout, multisampled, label] = effect
				? shader.bloom
					? [LAYOUT_EFFECT_BLOOM, LAYOUT_EFFECT_BLOOM_DEPTH_MS, `custom effect ${id}`]
					: [LAYOUT_EFFECT, LAYOUT_EFFECT_DEPTH_MS, `custom effect ${id}`]
				: kind === 'effectFold'
					? [LAYOUT_FINAL_EFFECTS, LAYOUT_FINAL_EFFECTS_DEPTH_MS, `folded effects ${id}`]
					: [
							kind === 'final' ? LAYOUT_FINAL : LAYOUT_FINAL_BLOOM,
							undefined,
							`custom tone curve ${id}`,
						];
			// An effect's own textures bind in a second group of the maps' layout.
			const maps = shader.textures > 0 ? [LAYOUT_MATERIAL_MAPS] : [];
			this.defineTemplate(id, {
				label,
				shader: shader.variants,
				pipeline: 'main',
				layouts: [layout, ...maps],
				multisampledLayouts: multisampled === undefined ? undefined : [multisampled, ...maps],
				vertexBuffers: [],
			});
			return;
		}
		// A material that reads the scene's depth binds the copy after its maps, or after the
		// frame's group when it has none. Its maps' group leaves a slot free for the copy.
		const scene = shader.sceneDepth === true ? [LAYOUT_MATERIAL_SCENE] : [];
		const maps = shader.sceneDepth === true ? LAYOUT_MATERIAL_MAPS_SCENE : LAYOUT_MATERIAL_MAPS;
		// A draw shader makes every vertex itself, so its pipelines read no vertex buffer and have
		// no prepass: its object has no mesh and no depth to write before the shading.
		this.defineTemplate(id, {
			label: `custom material ${id}`,
			shader: shader.variants,
			pipeline: 'main',
			layouts: [...(shader.textures > 0 ? [LAYOUT_FRAME, maps] : [LAYOUT_FRAME]), ...scene],
			// A material that declares its shadow caster's coverage, or whose WGSL sets the
			// surface's alpha, draws its casters' depth with a fragment stage, which drops the
			// pixels that its cutoff leaves out.
			depthFragment: shader.coverage === true || shader.alpha === true,
			// A material that names its mask draws the camera's depth prepass with a build of its
			// shader that returns that alpha, so the prepass keeps the same fragments.
			prepassCutout: shader.coverage === true || shader.alpha === true,
			...(shader.meshless === true
				? { vertexBuffers: [], meshless: true }
				: {
						meshLocations: shader.locations,
						vertexBuffers: INSTANCE_BUFFERS,
						ownPrepass: true,
					}),
		});
	}

	/**
	 * Gives a custom material's template the shader of a hot update, and forgets the shader modules
	 * of its old shader. The pipelines that `render` describes from then on use the new shader.
	 */
	replaceCustom(id: number, shader: CustomShader): void {
		if (shader.kind === 'compute') {
			this.computeTemplates.set(id, { shader: shader.variants });
			return;
		}
		const old = this.templates[id];
		for (const variant of Object.values(old?.shader ?? {}))
			if (variant.wgsl) this.modules.delete(variant.wgsl);
		this.templates[id] = undefined;
		this.defineCustom(id, shader);
	}

	/** The render template of this id. */
	template(id: number): RenderTemplate | undefined {
		return this.templates[id];
	}

	/** What `make` gives while `template` stands in for the render template of this id. */
	from<T>(id: number, template: RenderTemplate | undefined, make: () => T): T {
		const newest = this.templates[id];
		this.templates[id] = template;
		try {
			return make();
		} finally {
			this.templates[id] = newest;
		}
	}

	/** True when a template has this id. */
	has(id: number): boolean {
		return this.templates[id] !== undefined || this.computeTemplates.has(id);
	}

	/**
	 * True when the pipelines of a template draw objects of the scene: meshes, or a custom material's
	 * draw shader.
	 */
	drawsObjects(id: number): boolean {
		const template = this.templates[id];
		return template?.meshLocations !== undefined || template?.meshless === true;
	}

	/**
	 * True when a driver's refusal of a pipeline of the template is retried, and then its draws skip:
	 * the objects of the scene, and particles. A missing shader or a failed load skips any pipeline
	 * or pass (D-405).
	 */
	skipsRefused(id: number): boolean {
		return this.drawsObjects(id) || this.templates[id]?.skipsRefused === true;
	}

	/** True when a template that draws objects of the scene builds its pipelines from `shader`. */
	shadesObjects(shader: ShaderVariants): boolean {
		return this.templates.some(
			(template, id) => template?.shader === shader && this.drawsObjects(id),
		);
	}

	/** The name of a render pipeline of a template, for a message (`pipelineName`). */
	describe(id: number, permutation: number): string {
		return pipelineName(id, permutation, this.templates[id]?.label);
	}

	/** The shader variants of a template that exists. */
	variants(id: number): ShaderVariants {
		const template = this.templates[id];
		if (!template) throw new Error(`unknown render template ${id}`);
		return template.shader;
	}

	/**
	 * The permutation of the build that a pipeline of a template draws with, which is the build to
	 * load for it: a prepass that draws the build that shades takes that build's permutation.
	 */
	buildWord(id: number, permutation: number): number {
		const t = this.templates[id];
		return t && drawsShadingBuild(t, permutation)
			? (permutation & ~PERMUTATION_PREPASS) >>> 0
			: permutation;
	}

	/**
	 * Adds a render pipeline template under an id that no other template has. The shader of a
	 * feature that loads on first use has no variants until its module arrives.
	 */
	defineTemplate(id: number, template: RenderTemplate): void {
		if (this.templates[id]) throw new Error(`render pipeline template ${id} already exists`);
		const variants = Object.values(template.shader);
		if (
			variants.length > 0 &&
			!variants.some((variant) => variant.wgsl?.pipelines[template.pipeline])
		)
			throw new Error(`the shader of template ${id} has no pipeline ${template.pipeline}`);
		this.templates[id] = template;
	}

	layout(id: number): GPUBindGroupLayout {
		const layout = this.layouts[id];
		if (layout) return layout;
		const later = this.laterLayouts[id];
		if (!later) throw new Error(`unknown bind group layout ${id}`);
		const made = this.device.createBindGroupLayout(later);
		this.layouts[id] = made;
		return made;
	}

	/**
	 * The pipeline layout of an add-on compute pass whose code names its target's format: group 0
	 * binds the pass's block and its storage texture, and when the pass samples textures, group 1
	 * binds them as an effect's own textures bind.
	 */
	private computePipelineLayout(code: number): GPUPipelineLayout {
		const layout = layoutOfComputeFormat(code);
		let made = this.computeLayouts.get(code);
		if (!made) {
			const groups = [this.layout(layout)];
			if ((code & COMPUTE_MAPS_BIT) !== 0) groups.push(this.layout(LAYOUT_MATERIAL_MAPS));
			made = this.device.createPipelineLayout({ bindGroupLayouts: groups });
			this.computeLayouts.set(code, made);
		}
		return made;
	}

	/**
	 * Creates the modules of `shader` ahead of the pipelines that will share them: one for each entry
	 * point of its render pipelines, or a whole one for compute.
	 */
	prepareModule(label: string, shader: WgslShader): void {
		// The temporal upscale changes the text by the pipeline that draws with it, not known here.
		if (this.pixelShare !== 1) return;
		const entries = Object.values(shader.pipelines).flatMap((each) => [each.vertex, each.fragment]);
		for (const entry of entries.length > 0 ? entries : ['']) this.part(label, shader, entry);
	}

	/**
	 * The build of `shader` that a pipeline of `template` draws the scene with: the shader itself, or
	 * while the temporal upscale runs, the one that measures by the canvas's pixels. A light's map is
	 * no part of that picture, so what draws casters into one keeps its own text.
	 */
	private atCanvas(template: number, permutation: number, shader: WgslShader): WgslShader {
		if (
			this.pixelShare === 1 ||
			(permutation & PERMUTATION_CASTER) !== 0 ||
			template === TEMPLATE_SHADOW_CUTOUT ||
			template === TEMPLATE_SHADOW_CUTOUT_MAP ||
			!this.drawsObjects(template)
		)
			return shader;
		let made = this.canvasShaders.get(shader);
		if (!made) {
			made = { ...shader, source: atFullSize(shader.source, this.pixelShare) };
			this.canvasShaders.set(shader, made);
		}
		return made;
	}

	/** The ids of the overrides that `shader`'s entry point `entry` reads in the text that compiles. */
	private reads(shader: WgslShader, entry: string): ReadonlySet<number> {
		let byEntry = this.overrideReads.get(shader);
		if (!byEntry) {
			byEntry = new Map();
			this.overrideReads.set(shader, byEntry);
		}
		let read = byEntry.get(entry);
		if (!read) {
			read = overridesOf(this.part('', shader, entry).code);
			byEntry.set(entry, read);
		}
		return read;
	}

	/** The module that holds what `shader`'s entry point `entry` uses, or all of `shader`. */
	private part(label: string, shader: WgslShader, entry: string): HeldModule {
		let byEntry = this.modules.get(shader);
		if (!byEntry) {
			byEntry = new Map();
			this.modules.set(shader, byEntry);
		}
		let held = byEntry.get(entry);
		if (!held) {
			const source = leaveOut(shader.source, this.leftOut);
			const code = entry ? entryPart(source, entry) : source;
			held = this.modulesByCode.get(code);
			if (!held) {
				held = { module: this.device.createShaderModule({ label, code }), code, uses: 0 };
				this.modulesByCode.set(code, held);
			}
			byEntry.set(entry, held);
		}
		return held;
	}

	/**
	 * The module for a stage of a pipeline, which joins `held`, the modules that the pipeline's
	 * descriptor holds until its release.
	 */
	private module(
		held: HeldModule[],
		label: string,
		shader: WgslShader,
		entry = '',
	): GPUShaderModule {
		const part = this.part(label, shader, entry);
		part.uses++;
		held.push(part);
		return part.module;
	}

	/** The descriptor of a compute pipeline, which holds `shader` until its pipeline settles. */
	private computed(
		label: string,
		shader: WgslShader,
		layout: GPUPipelineLayout,
		entryPoint: string,
		constants?: Record<string, number>,
	): GPUComputePipelineDescriptor {
		const held: HeldModule[] = [];
		const module = this.module(held, label, shader);
		const descriptor = { label, layout, compute: { module, entryPoint, constants } };
		this.descriptorModules.set(descriptor, held);
		return descriptor;
	}

	/**
	 * Lets go of the shader modules that `descriptor` holds, once its pipeline has been built or
	 * refused. The descriptor itself keeps its reference for a retry, and a second release of the
	 * same descriptor changes nothing.
	 */
	release(descriptor: object): void {
		const modules = this.descriptorModules.get(descriptor);
		if (!modules) return;
		this.descriptorModules.delete(descriptor);
		let unused = false;
		for (const held of modules) if (--held.uses === 0) unused = true;
		if (unused) this.dropUnused(modules);
	}

	/**
	 * Lets go of the modules that a prepare made and no pipeline used. Called once the first frame
	 * has drawn, so a shader prepared for a pipeline that never came does not stay.
	 */
	releasePrepared(): void {
		this.dropUnused([...this.modulesByCode.values()]);
	}

	/** Forgets those of `modules` that no descriptor holds. */
	private dropUnused(modules: readonly HeldModule[]): void {
		for (const held of modules)
			if (held.uses === 0 && this.modulesByCode.get(held.code) === held)
				this.modulesByCode.delete(held.code);
		for (const [shader, byEntry] of this.modules) {
			for (const [entry, held] of byEntry)
				if (held.uses === 0 && modules.includes(held)) byEntry.delete(entry);
			if (byEntry.size === 0) this.modules.delete(shader);
		}
	}

	/** The shader modules held now: those whose pipelines are still being built. */
	get liveModules(): number {
		return this.modulesByCode.size;
	}

	/**
	 * The shader of a pipeline of render template `template`, with the code on first use that has
	 * arrived: the same object until more arrives. Throws a `MissingVariantError` when the template
	 * has no build for `permutation`.
	 */
	shaderOf(template: number, permutation: number, stateFlags: number): WgslShader {
		const t = this.templates[template];
		if (!t) throw new Error(`unknown render template ${template}`);
		const clouds = cloudsOnly(permutation, stateFlags);
		const build = this.buildWord(template, this.late?.buildOf(permutation, clouds) ?? permutation);
		const picked = variantFor(t.shader, build, 'wgsl')?.wgsl;
		if (!picked)
			throw new MissingVariantError(
				listedWord(build),
				`render template ${template}: ${missingVariant(build)}`,
			);
		return this.atCanvas(
			template,
			permutation,
			this.late?.wgsl(picked, { clouds, scatters: t.scatters }) ?? picked,
		);
	}

	/**
	 * How to build a render pipeline of a template, in the shader variant that its permutation bits
	 * pick, for meshes of a vertex format where the template draws meshes. Without a color format it
	 * draws depth only, and with the state that writes no color it keeps the color target untouched.
	 * The depth bias is in reversed depth, as the draw list holds it.
	 */
	render(
		template: number,
		permutation: number,
		colorFormat: GPUTextureFormat | undefined,
		depthFormat: GPUTextureFormat | undefined,
		sampleCount: number,
		stateFlags: number,
		vertexFormat: number,
		depthBias: number,
		depthBiasSlopeScale: number,
	): GPURenderPipelineDescriptor {
		const t = this.templates[template];
		if (!t) throw new Error(`unknown render template ${template}`);
		const ownPrepass = drawsOwnPrepass(t, permutation);
		const cutoutPrepass = drawsCutoutPrepass(t, permutation);
		const maskEntry = drawsMaskEntryPrepass(t, permutation);
		const shader = this.shaderOf(template, permutation, stateFlags);
		// The depth prepass draws into the bounce light's surface term, an `r8unorm` target: the
		// template's own mask build writes the surface's diffuse share there. A masked custom pair
		// keeps its coverage build, whose fragment cuts the shape's holes and writes the material
		// row's diffuse share, so a hole never writes depth or a mask. A masked or fading pair of an
		// engine template draws with its shading build's mask entry, which cuts the same holes, with
		// or without the surface term. A template without a mask build keeps every fragment and
		// writes one, so the gather treats it as a diffuse surface.
		const surfaceMask = colorFormat === 'r8unorm';
		if (maskEntry && shader.pipelines.mask === undefined)
			throw new Error(`render template ${template} has no mask entry for its cut-out prepass`);
		const maskPipeline =
			maskEntry || (surfaceMask && !cutoutPrepass && shader.pipelines.mask !== undefined);
		const entryPoints = shader.pipelines[maskPipeline ? 'mask' : t.pipeline];
		// A prepass that draws with the template's own vertex shader, or one that writes the
		// surface term without a mask build, takes a fragment that writes nothing, or one. The
		// cut-out prepass build keeps its own fragment, which drops the fragments that the mask or
		// the fade drops.
		const emptyFragment = !maskPipeline && !cutoutPrepass && (ownPrepass || surfaceMask);
		const skins = (permutation & PERMUTATION_SKIN) !== 0;
		const byIndex = (permutation & PERMUTATION_INSTANCE_INDEX) !== 0;
		const multisampled =
			t.multisampledLayouts !== undefined && (permutation & PERMUTATION_DEPTH_MULTISAMPLED) !== 0;
		// A custom material's shadow caster draws in the shadow passes, whose views bind the depth
		// template's group in place of the frame group, and its motion build in the motion pass,
		// whose view binds the motion frame group there.
		const caster = (permutation & PERMUTATION_CASTER) !== 0;
		const motion = template !== TEMPLATE_MOTION && (permutation & PERMUTATION_MOTION) !== 0;
		// Parallax reads the displacement map in the fragment stage too, through a layout of its own.
		const parallax = (permutation & PERMUTATION_PARALLAX) !== 0;
		// Six flags fill the low bits: five of them need 32 values, and parallax, the sixth, needs
		// the next 32, so a template starts every 64 keys and never shares one with its neighbour.
		const key =
			template * 64 +
			(skins ? 1 : 0) +
			(byIndex ? 2 : 0) +
			(multisampled ? 4 : 0) +
			(caster ? 8 : 0) +
			(motion ? 16 : 0) +
			(parallax ? 32 : 0);
		let layout = this.pipelineLayouts.get(key);
		if (!layout) {
			const listed = multisampled ? (t.multisampledLayouts as readonly number[]) : t.layouts;
			const own = parallax
				? listed.map((id) =>
						id === LAYOUT_MATERIAL_MAPS
							? LAYOUT_MATERIAL_MAPS_PARALLAX
							: id === LAYOUT_FRAME
								? LAYOUT_FRAME_PARALLAX
								: id,
					)
				: listed;
			const first = caster ? LAYOUT_DEPTH : motion ? LAYOUT_MOTION_FRAME : undefined;
			// A caster, motion or pick build shades no surface, so its shader binds no scene
			// depth. Its layout leaves that group out, and its draws bind no group there.
			const pick = (permutation & PERMUTATION_PICK) !== 0;
			const shaded =
				caster || motion || pick ? own.filter((id) => id !== LAYOUT_MATERIAL_SCENE) : own;
			const groups = [
				...(first === undefined ? shaded : [first, ...shaded.slice(1)]),
				...(skins ? [LAYOUT_JOINTS] : []),
				...(byIndex ? [LAYOUT_INSTANCE_INDEX] : []),
			];
			layout = this.device.createPipelineLayout({
				label: t.label,
				bindGroupLayouts: groups.map((id) => this.layout(id)),
			});
			this.pipelineLayouts.set(key, layout);
		}
		const held: HeldModule[] = [];
		const { vertex = '', fragment = '' } = entryPoints ?? {};
		const descriptor: GPURenderPipelineDescriptor = {
			label: t.label,
			layout,
			vertex: {
				module: this.module(held, t.label, shader, vertex),
				entryPoint: vertex,
				buffers: vertexBuffers(t, vertexFormat, permutation),
				constants: readConstants(scaleConstants(t, vertexFormat, permutation), () =>
					this.reads(shader, vertex),
				),
			},
			fragment: colorFormat
				? {
						module: emptyFragment
							? this.emptyFragmentModule()
							: this.module(held, t.label, shader, fragment),
						entryPoint: emptyFragment ? 'fs' : fragment,
						targets: colorTargets(colorFormat, template, permutation, stateFlags),
					}
				: t.depthFragment && !ownPrepass
					? {
							module: this.module(held, t.label, shader, fragment),
							entryPoint: fragment,
							targets: [],
						}
					: undefined,
			primitive: {
				topology: stateFlags & STATE_LINE_LIST ? 'line-list' : 'triangle-list',
				cullMode:
					stateFlags & STATE_CULL_NONE
						? 'none'
						: ((stateFlags & STATE_CULL_FRONT) !== 0) !== ((stateFlags & STATE_MIRRORED) !== 0)
							? 'front'
							: 'back',
				frontFace: 'ccw',
			},
			// Reversed depth: 1 at the near plane, 0 at the far plane. Without the depth test a surface
			// writes no depth either, as in three.js's WebGL renderer. After the depth prepass, the
			// opaque pass draws only at the depth that the prepass found. Compatibility mode needs a
			// bias clamp of 0.
			depthStencil: depthFormat
				? {
						format: depthFormat,
						depthWriteEnabled: (stateFlags & (STATE_NO_DEPTH_WRITE | STATE_NO_DEPTH_TEST)) === 0,
						depthCompare: depthCompare(stateFlags),
						depthBias,
						depthBiasSlopeScale,
						depthBiasClamp: 0,
					}
				: undefined,
			multisample: {
				count: sampleCount,
				alphaToCoverageEnabled: (stateFlags & STATE_ALPHA_TO_COVERAGE) !== 0,
			},
		};
		this.descriptorModules.set(descriptor, held);
		return descriptor;
	}

	/** The module of the fragment shader that writes nothing, which a template's own prepass draws with. */
	private emptyFragmentModule(): GPUShaderModule {
		this.emptyFragment ??= this.device.createShaderModule({
			label: 'empty fragment',
			code: EMPTY_FRAGMENT,
		});
		return this.emptyFragment;
	}

	/**
	 * Starts to build the pipelines that make mip levels, in the background, for each format whose
	 * levels the GPU makes. The first texture of each format then makes its levels without a
	 * compile inside the frame. `queue` gives each its turn. `failed` hears a build that fails, which
	 * is made again at first use.
	 */
	prebuildMipmaps(queue: BuildQueue, failed?: (error: unknown) => void): void {
		if (!this.mipmap) return;
		for (const format of MIP_FORMATS) {
			for (const [entry, pipelines] of [
				['main', this.mipPipelines],
				['scale', this.scalePipelines],
			] as const) {
				const descriptor = this.mipDescriptor(format, entry);
				queue
					.run(() => this.device.createRenderPipelineAsync(descriptor))
					.then(
						(pipeline) => {
							if (!pipelines.has(format)) pipelines.set(format, pipeline);
							this.release(descriptor);
						},
						(error: unknown) => {
							this.release(descriptor);
							failed?.(error);
						},
					);
			}
		}
	}

	/**
	 * The pipeline that makes mip levels of textures of `format`: the one built in the background
	 * when it is done, else one made at once.
	 */
	mipmaps(format: GPUTextureFormat): GPURenderPipeline {
		return this.cachedPipeline(this.mipPipelines, format, 'main');
	}

	/**
	 * The pipeline that draws a texture into the corner of a texture of `format`, at a size of its
	 * own: the one built in the background when it is done, else one made at once.
	 */
	mipScale(format: GPUTextureFormat): GPURenderPipeline {
		return this.cachedPipeline(this.scalePipelines, format, 'scale');
	}

	private cachedPipeline(
		pipelines: Map<GPUTextureFormat, GPURenderPipeline>,
		format: GPUTextureFormat,
		entry: 'main' | 'scale',
	): GPURenderPipeline {
		let pipeline = pipelines.get(format);
		if (!pipeline) {
			const descriptor = this.mipDescriptor(format, entry);
			try {
				pipeline = this.device.createRenderPipeline(descriptor);
			} finally {
				this.release(descriptor);
			}
			pipelines.set(format, pipeline);
		}
		return pipeline;
	}

	/** How to build the pipeline of `entry` for textures of `format`. */
	private mipDescriptor(
		format: GPUTextureFormat,
		entry: 'main' | 'scale',
	): GPURenderPipelineDescriptor {
		const shader = this.mipmap;
		if (!shader) throw missingShaderError('mip level', 0);
		const held: HeldModule[] = [];
		const { vertex, fragment } = shader.pipelines[entry] as WgslPipeline;
		const descriptor: GPURenderPipelineDescriptor = {
			label: entry === 'main' ? 'mipmaps' : 'mip scale',
			layout: 'auto',
			vertex: { module: this.module(held, 'mipmaps', shader, vertex), entryPoint: vertex },
			fragment: {
				module: this.module(held, 'mipmaps', shader, fragment),
				entryPoint: fragment,
				targets: [{ format }],
			},
		};
		this.descriptorModules.set(descriptor, held);
		return descriptor;
	}

	/**
	 * The shader variants of a compute template whose shader loads on first use, the skinning pass's
	 * or one of occlusion culling's, or undefined for a template whose shader the device's module of
	 * the start holds.
	 */
	computeVariants(template: number, permutation = 0): ShaderVariants | undefined {
		const custom = this.computeTemplates.get(template);
		if (custom) return custom.shader;
		if (template === TEMPLATE_SKIN) return this.skin;
		if (template === TEMPLATE_DEPTH_PYRAMID) return this.pyramid;
		if (template === TEMPLATE_FEATURE_ROWS) return this.featureRows;
		if (template === TEMPLATE_CLUSTER) return this.cluster;
		if (template === TEMPLATE_CULL && permutation & PERMUTATION_MOTION) return this.cullMotion;
		if (EXPOSURE_ENTRY_POINTS[template] !== undefined) return this.exposureHistogram;
		return OCCLUSION_ENTRY_POINTS[template] !== undefined ? this.occlusion : undefined;
	}

	/**
	 * How to build a compute pipeline of a template: culling or a phase of occlusion culling, the
	 * depth pyramid, skinning, or a step of light clustering. The skinning pass takes the build of
	 * its permutation bits (see `SKIN_BUILDS`).
	 */
	compute(template: number, permutation: number): GPUComputePipelineDescriptor {
		const custom = this.computeTemplates.get(template);
		if (custom) {
			const shader = variantFor(custom.shader, 0, 'wgsl')?.wgsl;
			if (!shader) throw new Error(`the compute pass's shader has not arrived`);
			return this.computed(
				`compute pass ${template}`,
				shader,
				this.computePipelineLayout(permutation),
				computeEntryPoint(shader.source),
			);
		}
		if (template === TEMPLATE_SKIN) {
			const tangent = (permutation & PERMUTATION_VERTEX_TANGENT) !== 0 ? ' tangent' : '';
			const color = (permutation & PERMUTATION_VERTEX_COLOR) !== 0 ? ' color' : '';
			const shader = variantFor(this.skin, permutation, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('skinning', permutation);
			const constants = readConstants(
				this.floatSkinnedDirections ? { [NARROW_DIRECTIONS_ID]: 0 } : undefined,
				() => this.reads(shader, ''),
			);
			return this.computed(`skin${tangent}${color}`, shader, this.skinLayout, 'main', constants);
		}
		if (template === TEMPLATE_CULL && permutation & PERMUTATION_MOTION) {
			const shader = variantFor(this.cullMotion, permutation, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('motion culling', permutation);
			return this.computed('cull motion', shader, this.cullLayout, CULL_ENTRY_POINT);
		}
		if (isCullTemplate(template)) {
			if (!this.cull) throw missingShaderError('culling', 0);
			const entryPoint = cullEntryPoint(template);
			return this.computed(
				entryPoint === CULL_ENTRY_POINT ? 'cull' : `cull ${entryPoint}`,
				this.cull,
				this.cullLayout,
				entryPoint,
			);
		}
		const phase = OCCLUSION_ENTRY_POINTS[template];
		if (phase) {
			const shader = variantFor(this.occlusion, 0, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('occlusion culling', 0);
			return this.computed(`occlusion ${phase}`, shader, this.cullLayout, phase);
		}
		if (template === TEMPLATE_CLUSTER) {
			const shader = this.cluster ? variantFor(this.cluster, 0, 'wgsl')?.wgsl : undefined;
			if (!shader) throw missingShaderError('cluster', 0);
			return this.computed('cluster cull', shader, this.clusterLayout, 'main');
		}
		if (template === TEMPLATE_DEPTH_PYRAMID) {
			const shader = variantFor(this.pyramid, 0, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('depth pyramid', 0);
			return this.computed('depth pyramid', shader, this.pyramidLayout, 'main');
		}
		if (template === TEMPLATE_FEATURE_ROWS) {
			const shader = variantFor(this.featureRows, 0, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('feature rows', 0);
			this.featureRowsLayout ??= this.device.createPipelineLayout({
				bindGroupLayouts: [this.layout(LAYOUT_FEATURE_ROWS)],
			});
			return this.computed('feature rows', shader, this.featureRowsLayout, 'main');
		}
		const exposureEntry = EXPOSURE_ENTRY_POINTS[template];
		if (exposureEntry) {
			const shader = variantFor(this.exposureHistogram, 0, 'wgsl')?.wgsl;
			if (!shader) throw missingShaderError('exposure histogram', 0);
			this.exposureLayout ??= this.device.createPipelineLayout({
				bindGroupLayouts: [this.layout(LAYOUT_EXPOSURE)],
			});
			return this.computed(`exposure ${exposureEntry}`, shader, this.exposureLayout, exposureEntry);
		}
		if (
			template === TEMPLATE_LIGHT_DEPTH ||
			template === TEMPLATE_LIGHT_DEPTH_MS ||
			template === TEMPLATE_LIGHT_DEPTH_CLEAR ||
			template === TEMPLATE_LIGHT_DEPTH_CLEAR_MS
		) {
			const multisampled =
				template === TEMPLATE_LIGHT_DEPTH_MS || template === TEMPLATE_LIGHT_DEPTH_CLEAR_MS;
			const clear =
				template === TEMPLATE_LIGHT_DEPTH_CLEAR || template === TEMPLATE_LIGHT_DEPTH_CLEAR_MS;
			const shader = multisampled ? this.lightDepthMs : this.lightDepth;
			if (!shader) throw missingShaderError('light depth', 0);
			return this.computed(
				clear ? 'light depth clear' : 'light depth',
				shader,
				multisampled ? this.lightDepthMsLayout : this.lightDepthLayout,
				clear ? 'clear_reduction' : 'reduce_depth',
			);
		}
		const entryPoint = LIGHT_ENTRY_POINTS[template];
		if (!entryPoint) throw new Error(`unknown compute template ${template}`);
		const shader = this.lightClusters;
		if (!shader) throw missingShaderError('light clustering', 0);
		return this.computed(entryPoint, shader, this.lightLayout, entryPoint);
	}
}
