// Programs of the WebGL2 backend. Each render pipeline draws with a GLSL program that the shader
// build translated from WGSL. A program compiles when the first pipeline of its template and
// permutation is created, and pipelines for other vertex formats share it, because WebGL2 keeps a
// mesh's vertex layout in its vertex array, not in the program. Its link result is read only when
// it is first drawn with, so the driver can compile a frame's programs in parallel. Only
// development builds define the templates of the debug lines and the debug views, so release
// builds hold none of them.
//
// A mesh template draws the depth prepass with the vertex shader of the build that shades, and a
// fragment shader that writes nothing. The prepass then computes each position with the shader
// that the opaque pass computes it with, so its test for equal depth passes on the nearest
// surface. A separate depth-only program gave other depths in Chrome on a Mac, although both
// programs mark the position invariant.

import { EngineError } from '../../errors/engine-error';
import {
	FORMAT_R8_UNORM,
	PERMUTATION_ALPHA_MASK,
	PERMUTATION_LOD_FADE,
	PERMUTATION_PREPASS,
	TEMPLATE_ACCUMULATE,
	TEMPLATE_AO,
	TEMPLATE_AO_DENOISE,
	TEMPLATE_AO_DEPTH,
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
	TEMPLATE_CLOUD_MARCH,
	TEMPLATE_CLOUD_MARCH_ATMOSPHERE,
	TEMPLATE_CLOUD_MARCH_LAYERS,
	TEMPLATE_CLOUD_SHADOW_LAYERS,
	TEMPLATE_DEBUG_LINES,
	TEMPLATE_DEBUG_LIT_CHANNEL,
	TEMPLATE_DEBUG_LIT_CHANNEL_MAPS,
	TEMPLATE_DEBUG_VIEW,
	TEMPLATE_DECAL,
	TEMPLATE_DECAL_MAPS,
	TEMPLATE_DOF_BLUR,
	TEMPLATE_DOF_COMPOSITE,
	TEMPLATE_DOF_FILTER,
	TEMPLATE_DOF_SETUP,
	TEMPLATE_EXPOSURE_ADAPT,
	TEMPLATE_EXPOSURE_LUMINANCE,
	TEMPLATE_FINAL,
	TEMPLATE_FINAL_BLOOM,
	TEMPLATE_FOG_APPLY,
	TEMPLATE_FOG_BLOCK,
	TEMPLATE_FOG_LIGHT,
	TEMPLATE_FOG_SUM,
	TEMPLATE_INSTANCED_LIT,
	TEMPLATE_INSTANCED_STANDARD_MAPS,
	TEMPLATE_INSTANCED_TEXCOORDS,
	TEMPLATE_INSTANCED_UNLIT,
	TEMPLATE_INSTANCED_UNLIT_MAP,
	TEMPLATE_LIGHT_MAP_VIEW,
	TEMPLATE_LIGHT_MAP_VIEW_MAPS,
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
	TEMPLATE_MOTION_BLUR_SPREAD,
	TEMPLATE_MOTION_VIEW,
	TEMPLATE_OUTLINE_MASK,
	TEMPLATE_PARTICLE,
	TEMPLATE_PARTICLE_DEPTH,
	TEMPLATE_PARTICLE_MAP,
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
	TEMPLATE_SKY_TABLE,
	TEMPLATE_SPRITE,
	TEMPLATE_SPRITE_MAP,
	TEMPLATE_SSR_REDUCE,
	TEMPLATE_SSR_TRACE,
	TEMPLATE_SUBSURFACE,
	TEMPLATE_SUBSURFACE_BLUR,
	TEMPLATE_SUBSURFACE_COMPOSITE,
	TEMPLATE_SUBSURFACE_MAPS,
	TEMPLATE_TAA_COPY,
	TEMPLATE_TAA_RESOLVE,
	TEMPLATE_TONE_MASK,
	TEMPLATE_TRANSMISSION_COPY,
	TEMPLATE_WEIGHTED_COMPOSITE,
	TEMPLATE_WEIGHTED_DEPTH,
} from '../../generated/gpu';
import {
	DEPTH_MAPPING_UNIFORM,
	type DeviceShaders,
	type GlslProgram,
	type GlslStage,
	type ShaderVariants,
} from '../../generated/shaders';
import type { CustomShader } from '../../shared/images';
import type { LeftOutPart } from '../../shared/left-out';
import type { BuildTimes } from '../build-times';
import { debugShader } from '../debug-shaders';
import { LINE_VERTICES } from '../line-vertices';
import { PARTICLE_RECORDS } from '../particle-records';
import { cloudsOnly, type SunJoin } from '../sun-join';
import { listedWord, MissingVariantError, missingVariant, variantFor } from '../variants';
import type { DepthSetup } from './depth';
import { leaveOutGlsl } from './leave-out';

declare const __NULL3D_DEV__: boolean | undefined;

/**
 * True in development builds, which add the debug views' templates. This file reads the constant
 * itself, as the files that load on first use do. It loads with its GPU path's renderers, apart from
 * the start's files, so a check through the shared constant would keep the debug views' shaders in
 * the start's files of a production build. A check that folds within this file drops them.
 */
const DEV: boolean = typeof __NULL3D_DEV__ === 'undefined' ? true : __NULL3D_DEV__;

/**
 * The first slot of each bind group. A slot is a uniform block binding point, a sampler's place and
 * the place where a bind group leaves a texture, and each binding of a group takes its group's
 * first slot plus its binding number. The per-frame group, which holds the most bindings, comes
 * first, with sixteen. Group 1 has eight slots (the backgrounds' groups, of which the physical sky's
 * holds the most: its values, three tables and two samplers, and the volumetric cloud tier's noise
 * field and its sampler), group 2 ten (the instance textures, then the two textures that skinned
 * meshes read, the two that morphed meshes read, and the two textures of the row values of instance
 * batches) and group 3 the last eighteen: the eight map textures, then their samplers, of which the
 * standard material's shared map units take the first six of each, then the displacement map's
 * texture and sampler. Group 4 holds the scene depth that decals read. Slots are no texture units:
 * each program numbers the textures it reads from unit 0, so the groups' bindings never run out of
 * units. The groups' uniform blocks stay below the fewest binding points that WebGL2 allows.
 */
const GROUP_BASES = Uint8Array.of(0, 16, 24, 34, 52);

/** The fewest uniform block binding points that a WebGL2 context has. */
export const MIN_UNIFORM_BLOCK_SLOTS = 24;

/**
 * The texture unit that texture uploads and copies use, apart from the units that programs read:
 * the last of the 32 that every WebGL2 context has.
 */
export const UPLOAD_UNIT = 31;

/**
 * The fewest texture units that a WebGL2 context gives each shader stage. A program whose stage
 * reads more would fail to link on some devices.
 */
export const MIN_STAGE_TEXTURE_UNITS = 16;

/** The slot of a binding of a bind group: its texture unit, uniform block binding point or sampler's place. */
export function slotOf(group: number, binding: number): number {
	return (GROUP_BASES[group] as number) + binding;
} /** The sampler slot of a texture that a shader reads with `texelFetch`, which needs no sampler. */
export const NO_SAMPLER = -1;

/**
 * The texture units that one stage of a program reads: its distinct texture slots, since two
 * entries of one slot read one texture. A stage that reads more than
 * [`MIN_STAGE_TEXTURE_UNITS`] fails to link on the devices that give their stages the fewest
 * units, so the engine refuses the program before the driver does.
 */
export function stageUnitCount(stage: GlslStage): number {
	const slots = new Set<number>();
	for (const texture of stage.textures) slots.add(slotOf(texture.group, texture.binding));
	return slots.size;
}

/**
 * The texture units that each stage of a context reads: the vertex stage's, then the fragment
 * stage's. A WebGL2 device gives its stages at least [`MIN_STAGE_TEXTURE_UNITS`] each. The last of
 * a context's units carries uploads and copies, so a program reads at most one fewer.
 */
export function stageTextureUnits(gl: WebGL2RenderingContext): readonly [number, number] {
	const used = (units: number) => Math.min(units, UPLOAD_UNIT);
	return [
		used(gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) as number),
		used(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number),
	];
}

/**
 * Throws E1209 when one stage of a program reads more textures than the device's stage has units.
 * The engine hands out the stage's units, so a material that asks for too many hears about it,
 * rather than the device failing to link a shader that then draws nothing. `limit` is the units
 * that the device reports for the stage.
 */
export function checkStageUnits(
	stage: GlslStage,
	stageName: 'vertex' | 'fragment',
	limit: number,
): void {
	const units = stageUnitCount(stage);
	if (units <= limit) return;
	throw new EngineError(
		'E1209',
		`a WebGL2 program reads ${units} textures in its ${stageName} stage, and a stage has ${limit} units: give the material fewer textures.`,
	);
}

/**
 * How the backend builds the programs of one render pipeline template: the shader's variants, of
 * which a pipeline's permutation word picks one, and the render pipeline that the template draws
 * with.
 */
export interface GlslTemplate {
	readonly shader: ShaderVariants;
	readonly pipeline: string;
	/**
	 * For a template that draws from a vertex buffer of its own, not from a mesh: the layout of the
	 * buffer in slot 0, as WebGPU describes it.
	 */
	readonly vertices?: GPUVertexBufferLayout;
	/**
	 * True for a template that draws meshes, whose pipelines with the `PREPASS` bit draw the depth
	 * prepass: with the vertex shader of the template's build without that bit, and a fragment
	 * shader that writes nothing. A pair that drops fragments, by its mask or by its level fade's
	 * dither, draws with that build's mask program instead, whose fragment drops the same ones.
	 */
	readonly meshPrepass?: boolean;
	/**
	 * True for a template that draws the scene's objects, whose builds vary with each material's
	 * features, so a scene draws with a few of the builds that a shader's files hold.
	 */
	readonly objects?: boolean;
	/**
	 * For a template whose builds compile ahead of the pipelines that take them, once a preload has
	 * brought their file: when they start.
	 *
	 * - `'start'`: once the file arrives. A particle system with a map draws nothing until its map is
	 *   live, and then draws with the map's template: often after the first frame's other programs
	 *   compiled together, so its first draw would wait for a compile of its own.
	 * - `'play'`: once the first frame is on the screen. Sprites, lines, decals and the backgrounds
	 *   have a few builds in a file, so the first ones that a sketch adds during play draw at once.
	 *   A background replaces the one before it, so a frame that waited for its program would show
	 *   neither.
	 */
	readonly early?: 'start' | 'play';
}

/**
 * The fragment shader of the depth prepass, which writes no light. Where the prepass draws the
 * bounce light's surface term, it writes the diffuse share of a surface whose material names none:
 * one, so the gather treats it as a diffuse surface.
 */
const PREPASS_FRAGMENT: GlslStage = {
	source:
		'#version 300 es\nprecision highp float;\nlayout(location = 0) out vec4 surface_mask;\nvoid main() { surface_mask = vec4(1.0); }\n',
	uniformBlocks: [],
	textures: [],
};

/**
 * The permutation of the build that a pipeline of a template draws with: a mesh template's prepass
 * takes the vertex shader of its build without the `PREPASS` bit. The word's top bit makes
 * JavaScript's `&` negative, so the result turns back to unsigned.
 */
export function buildPermutation(template: GlslTemplate, permutation: number): number {
	return template.meshPrepass ? (permutation & ~PERMUTATION_PREPASS) >>> 0 : permutation;
}

/** A linked, or linking, program, which every pipeline of its template and permutation shares. */
export interface Program {
	/** The GL program, which a second link at the first use may replace (see `prepareProgram`). */
	program: WebGLProgram;
	/** The sources that it compiles, which may change while it waits for its turn. */
	source: GlslProgram;
	/** The template that gave the sources. An edit gives a custom material's later programs another. */
	readonly defined?: GlslTemplate;
	shaders: readonly WebGLShader[];
	/** The location of naga's first-instance uniform, when the vertex shader has one. */
	firstInstance: WebGLUniformLocation | null;
	firstInstanceValue: number;
	/**
	 * Triples of a texture unit that the program reads, the slot where bind groups leave the
	 * unit's texture, and the slot of the sampler it reads the unit with, or `NO_SAMPLER`. Units
	 * count from 0, one for each texture the program reads. GLSL joins each texture with its
	 * sampler, so the backend binds each triple's texture and sampler to its unit.
	 */
	textureUnits: readonly number[];
	/** True once the link result was checked and the blocks and textures were bound. */
	ready: boolean;
	/**
	 * True when the program compiles in the background: until it has, the draws that use it draw
	 * nothing. Otherwise its first draw waits for the compile.
	 */
	background: boolean;
	/**
	 * For a joined effects' shader: its template, when its compile started, and whether it failed,
	 * which leaves its draws drawing nothing while its effects go back to a pass each.
	 */
	joined?: { readonly template: number; readonly start: number; failed: boolean };
	/**
	 * Set for a program that a start compiles ahead of its pipeline, by what named it: the list of
	 * the last start's first frame, or the page's `preload`. No frame waits for it until a pipeline
	 * takes it.
	 */
	early?: 'listed' | 'preloaded';
	/**
	 * True until the compile starts, for a program that waits its turn in the queue (see
	 * `ProgramQueue`). The draws that use it draw nothing until then.
	 */
	waiting?: boolean;
	/** Set when a program that waits for its turn is a second link (`relink`). */
	relinks?: boolean;
	/** The number of the last replay that set the program, for one that a pipeline draws with. */
	setIn?: number;
	/** In development builds, when a program of the queue started to compile. */
	startedAt?: number;
	/**
	 * For a program of a template that draws the scene's meshes: its template and permutation, which
	 * name it, and whether the driver refused to link it twice, which leaves its draws drawing
	 * nothing while the frames go on.
	 */
	objects?: { readonly template: number; readonly permutation: number; refused: boolean };
}

/** A render pipeline: its program, and the fixed-function state and vertex format it asks for. */
export interface Pipeline {
	readonly program: Program;
	/** The faces it culls: GL's `BACK` or `FRONT`, or 0 for none. */
	readonly cull: number;
	/** True when it draws with a depth target, whose test it then runs. */
	readonly depth: boolean;
	/** True when it writes depth. */
	readonly depthWrite: boolean;
	/** GL's depth function for its depth test, in the backend's depth mode. */
	readonly depthFunc: number;
	/** True when it writes color. */
	readonly colorWrite: boolean;
	/** The blend mode: a `STATE_BLEND_*` flag, or 0 for none. */
	readonly blend: number;
	/** True when the fragment's alpha decides which of the pixel's samples it covers. */
	readonly alphaToCoverage: boolean;
	/** GL's polygon offset for the backend's depth mode: its factor and its units. */
	readonly offsetFactor: number;
	readonly offsetUnits: number;
	/** The vertex format of the meshes it draws, which places their attributes in vertex arrays. */
	readonly vertexFormat: number;
	/** The primitive that its draws make: GL's `TRIANGLES`, or `LINES`. */
	readonly mode: number;
	/** The layout of its template's own vertex buffer, for a template that draws no mesh. */
	readonly vertices: GPUVertexBufferLayout | undefined;
}

/**
 * The template of a custom shader. A custom material's prepass draws with its own vertex shader,
 * as every mesh's does. A custom effect's or tone curve's template draws one triangle, as the
 * final pass does.
 */
export function customTemplate(shader: CustomShader): GlslTemplate {
	return shader.kind === undefined
		? { shader: shader.variants, pipeline: 'main', meshPrepass: true, objects: true }
		: { shader: shader.variants, pipeline: 'main' };
}

/** The engine's render pipeline templates, by template id, from the shaders the device loaded. */
export function engineTemplates(shaders: DeviceShaders): (GlslTemplate | undefined)[] {
	const templates: (GlslTemplate | undefined)[] = [];
	const mesh = (shader: ShaderVariants): GlslTemplate => ({
		shader,
		pipeline: 'main',
		meshPrepass: true,
		objects: true,
	});
	templates[TEMPLATE_INSTANCED_LIT] = mesh(shaders.lit);
	templates[TEMPLATE_INSTANCED_UNLIT] = mesh(shaders.unlit);
	templates[TEMPLATE_INSTANCED_TEXCOORDS] = mesh(shaders.texcoords);
	templates[TEMPLATE_INSTANCED_UNLIT_MAP] = mesh(shaders.unlit_map);
	templates[TEMPLATE_INSTANCED_STANDARD_MAPS] = mesh(shaders.standard_maps);
	templates[TEMPLATE_SUBSURFACE] = mesh(shaders.subsurface);
	templates[TEMPLATE_SUBSURFACE_MAPS] = mesh(shaders.subsurface_maps);
	templates[TEMPLATE_FINAL] = { shader: shaders.final, pipeline: 'main' };
	templates[TEMPLATE_FINAL_BLOOM] = { shader: shaders.final, pipeline: 'main' };
	templates[TEMPLATE_BLOOM] = { shader: shaders.bloom, pipeline: 'main' };
	templates[TEMPLATE_SHADOW_DEPTH] = {
		shader: shaders.shadow_depth,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_SHADOW_CUTOUT] = {
		shader: shaders.shadow_cutout,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_SHADOW_CUTOUT_MAP] = {
		shader: shaders.shadow_cutout_map,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_SHADOW_TINT] = {
		shader: shaders.shadow_tint,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_SHADOW_TINT_CUTOUT] = {
		shader: shaders.shadow_tint_cutout,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_SHADOW_TINT_CUTOUT_MAP] = {
		shader: shaders.shadow_tint_cutout_map,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_OUTLINE_MASK] = {
		shader: shaders.outline_mask,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_TONE_MASK] = { shader: shaders.tone_mask, pipeline: 'main' };
	templates[TEMPLATE_MOTION] = { shader: shaders.motion, pipeline: 'main', objects: true };
	templates[TEMPLATE_PICK] = { shader: shaders.pick, pipeline: 'main', objects: true };
	templates[TEMPLATE_PICK_MAPS] = { shader: shaders.pick_maps, pipeline: 'main', objects: true };
	templates[TEMPLATE_PICK_TEXTURE_MAPS] = {
		shader: shaders.pick_texture_maps,
		pipeline: 'main',
		objects: true,
	};
	templates[TEMPLATE_PICK_RESOLVE] = { shader: shaders.pick_resolve, pipeline: 'main' };
	// Sprites turn their quads to face the camera, so their prepass draws with their own vertex
	// shader too.
	templates[TEMPLATE_SPRITE] = {
		shader: shaders.sprite,
		pipeline: 'main',
		meshPrepass: true,
		early: 'play',
	};
	templates[TEMPLATE_SPRITE_MAP] = {
		shader: shaders.sprite_map,
		pipeline: 'main',
		meshPrepass: true,
		early: 'play',
	};
	// Particles read their system's records, one for each instance.
	templates[TEMPLATE_PARTICLE] = {
		shader: shaders.particle,
		pipeline: 'main',
		vertices: PARTICLE_RECORDS,
		objects: true,
	};
	templates[TEMPLATE_PARTICLE_MAP] = {
		shader: shaders.particle_map,
		pipeline: 'main',
		vertices: PARTICLE_RECORDS,
		objects: true,
		early: 'start',
	};
	// The soft particles' depth copy reads the one-sample copy of the depth that the backend keeps.
	templates[TEMPLATE_PARTICLE_DEPTH] = { shader: shaders.particle_depth, pipeline: 'main' };
	templates[TEMPLATE_LINE] = { shader: shaders.line, pipeline: 'main', early: 'play' };
	templates[TEMPLATE_LINE_LIT] = { shader: shaders.line_lit, pipeline: 'main', early: 'play' };
	templates[TEMPLATE_BACKGROUND] = {
		shader: shaders.background,
		pipeline: 'main',
		early: 'play',
	};
	templates[TEMPLATE_BACKGROUND_CUBE] = {
		shader: shaders.background_cube,
		pipeline: 'main',
		early: 'play',
	};
	templates[TEMPLATE_BACKGROUND_SKY] = { shader: shaders.sky, pipeline: 'main', early: 'play' };
	templates[TEMPLATE_BACKGROUND_ATMOSPHERE] = {
		shader: shaders.sky_physical,
		pipeline: 'main',
		early: 'play',
	};
	templates[TEMPLATE_BACKGROUND_ATMOSPHERE_STARS] = {
		shader: shaders.sky_stars,
		pipeline: 'main',
		early: 'play',
	};
	templates[TEMPLATE_BACKGROUND_CLOUDS] = { shader: shaders.sky_volume, pipeline: 'main' };
	templates[TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE] = {
		shader: shaders.sky_volume_physical,
		pipeline: 'main',
	};
	// The camera's cloud step, and its draw over the sky from the step's history.
	templates[TEMPLATE_CLOUD_MARCH] = { shader: shaders.sky_volume, pipeline: 'accumulate' };
	templates[TEMPLATE_CLOUD_MARCH_ATMOSPHERE] = {
		shader: shaders.sky_volume_physical,
		pipeline: 'accumulate',
	};
	templates[TEMPLATE_BACKGROUND_CLOUDS_HISTORY] = {
		shader: shaders.sky_volume,
		pipeline: 'composite',
	};
	templates[TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE_HISTORY] = {
		shader: shaders.sky_volume_physical,
		pipeline: 'composite',
	};
	// The physical sky's layered clouds draw as its volumetric clouds do, from a shader of their own.
	templates[TEMPLATE_BACKGROUND_CLOUD_LAYERS] = {
		shader: shaders.sky_volume_layers,
		pipeline: 'main',
	};
	templates[TEMPLATE_CLOUD_MARCH_LAYERS] = {
		shader: shaders.sky_volume_layers,
		pipeline: 'accumulate',
	};
	templates[TEMPLATE_BACKGROUND_CLOUD_LAYERS_HISTORY] = {
		shader: shaders.sky_volume_layers,
		pipeline: 'composite',
	};
	templates[TEMPLATE_CLOUD_SHADOW_LAYERS] = { shader: shaders.cloud_shadow, pipeline: 'main' };
	templates[TEMPLATE_SKY_TABLE] = { shader: shaders.sky_tables, pipeline: 'main', early: 'play' };
	// WebGL2's depth step always reads one sample: the backend keeps a copy of one sample of a
	// multisampled depth target that a shader reads.
	templates[TEMPLATE_AO_DEPTH] = { shader: shaders.ao, pipeline: 'depth' };
	templates[TEMPLATE_AO] = { shader: shaders.ao, pipeline: 'horizon' };
	templates[TEMPLATE_AO_DENOISE] = { shader: shaders.ao, pipeline: 'denoise' };
	// Depth of field's steps read the same one-sample copy of the depth.
	templates[TEMPLATE_DOF_SETUP] = { shader: shaders.dof, pipeline: 'setup' };
	templates[TEMPLATE_DOF_BLUR] = { shader: shaders.dof, pipeline: 'gather' };
	templates[TEMPLATE_DOF_FILTER] = { shader: shaders.dof, pipeline: 'tent' };
	templates[TEMPLATE_DOF_COMPOSITE] = { shader: shaders.dof, pipeline: 'composite' };
	templates[TEMPLATE_MOTION_BLUR_SETUP] = { shader: shaders.motion_blur, pipeline: 'setup' };
	templates[TEMPLATE_MOTION_BLUR_LONGEST] = { shader: shaders.motion_blur, pipeline: 'longest' };
	templates[TEMPLATE_MOTION_BLUR_SPREAD] = { shader: shaders.motion_blur, pipeline: 'spread' };
	templates[TEMPLATE_MOTION_BLUR_GATHER] = { shader: shaders.motion_blur, pipeline: 'gather' };
	// The volumetric fog's steps: the light step reads the camera's frame group as the background
	// does, and the apply step the same one-sample copy of the depth.
	templates[TEMPLATE_FOG_LIGHT] = { shader: shaders.fog_light, pipeline: 'light' };
	templates[TEMPLATE_FOG_BLOCK] = { shader: shaders.fog_volume, pipeline: 'block' };
	templates[TEMPLATE_FOG_SUM] = { shader: shaders.fog_volume, pipeline: 'sum' };
	templates[TEMPLATE_FOG_APPLY] = { shader: shaders.fog_volume, pipeline: 'apply' };
	templates[TEMPLATE_TRANSMISSION_COPY] = { shader: shaders.transmission_copy, pipeline: 'main' };
	// Temporal anti-aliasing's resolve reads the same one-sample copy of the depth.
	templates[TEMPLATE_TAA_RESOLVE] = { shader: shaders.taa, pipeline: 'resolve' };
	templates[TEMPLATE_TAA_COPY] = { shader: shaders.taa_copy, pipeline: 'main' };
	templates[TEMPLATE_ACCUMULATE] = { shader: shaders.accumulate, pipeline: 'main' };
	// The subsurface blur's down step reads the same one-sample copy of the depth.
	templates[TEMPLATE_SUBSURFACE_BLUR] = { shader: shaders.subsurface_blur, pipeline: 'across' };
	templates[TEMPLATE_SUBSURFACE_COMPOSITE] = { shader: shaders.subsurface_blur, pipeline: 'down' };
	templates[TEMPLATE_SSR_REDUCE] = { shader: shaders.ssr_reduce, pipeline: 'reduce' };
	templates[TEMPLATE_SSR_TRACE] = { shader: shaders.ssr, pipeline: 'trace' };
	templates[TEMPLATE_BOUNCE_TRACE] = { shader: shaders.bounce, pipeline: 'trace' };
	templates[TEMPLATE_BOUNCE_DENOISE] = { shader: shaders.bounce, pipeline: 'denoise' };
	templates[TEMPLATE_BOUNCE_MEASURE] = { shader: shaders.bounce, pipeline: 'measure' };
	templates[TEMPLATE_BOUNCE_ESTIMATE] = { shader: shaders.bounce, pipeline: 'estimate' };
	// The weighted layer's depth copy reads the same one-sample copy of the depth.
	templates[TEMPLATE_WEIGHTED_COMPOSITE] = { shader: shaders.weighted_composite, pipeline: 'main' };
	templates[TEMPLATE_WEIGHTED_DEPTH] = { shader: shaders.weighted_depth, pipeline: 'main' };
	// So does the one-sample layer's depth copy.
	templates[TEMPLATE_SINGLE_COMPOSITE] = { shader: shaders.single_composite, pipeline: 'main' };
	templates[TEMPLATE_SINGLE_DEPTH] = { shader: shaders.single_depth, pipeline: 'main' };
	// The moment layer's steps and its colour builds, which draw meshes with their own shader
	// entries so that their builds load with the layer alone.
	templates[TEMPLATE_MOMENT_COMPOSITE] = { shader: shaders.moment_composite, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_DEPTH] = { shader: shaders.moment_depth, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_SMAA_EDGES] = { shader: shaders.moment_smaa_edges, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_SMAA_BLEND] = { shader: shaders.moment_smaa_blend, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_SMAA_RESOLVE] = {
		shader: shaders.moment_smaa_resolve,
		pipeline: 'main',
	};
	templates[TEMPLATE_MOMENT_LIT] = { shader: shaders.moment_lit, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_STANDARD_MAPS] = {
		shader: shaders.moment_standard_maps,
		pipeline: 'main',
	};
	templates[TEMPLATE_MOMENT_UNLIT] = { shader: shaders.moment_unlit, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_UNLIT_MAP] = { shader: shaders.moment_unlit_map, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_SPRITE] = { shader: shaders.moment_sprite, pipeline: 'main' };
	templates[TEMPLATE_MOMENT_SPRITE_MAP] = { shader: shaders.moment_sprite_map, pipeline: 'main' };
	// Decals draw in a pass of their own, never in the depth prepass.
	templates[TEMPLATE_DECAL] = { shader: shaders.decal, pipeline: 'main', early: 'play' };
	templates[TEMPLATE_DECAL_MAPS] = {
		shader: shaders.decal_maps,
		pipeline: 'main',
		early: 'play',
	};
	// The automatic exposure meters with its downsample on WebGL2, which has no compute shaders.
	templates[TEMPLATE_EXPOSURE_LUMINANCE] = { shader: shaders.exposure, pipeline: 'downsample' };
	templates[TEMPLATE_EXPOSURE_ADAPT] = { shader: shaders.exposure, pipeline: 'adapt' };
	templates[TEMPLATE_LOCAL_EXPOSURE_LIGHT] = { shader: shaders.local_exposure, pipeline: 'light' };
	templates[TEMPLATE_LOCAL_EXPOSURE_GRID] = { shader: shaders.local_exposure, pipeline: 'grid' };
	templates[TEMPLATE_LOCAL_EXPOSURE_ATLAS] = { shader: shaders.local_exposure, pipeline: 'atlas' };
	if (DEV) {
		templates[TEMPLATE_DEBUG_LINES] = {
			shader: debugShader('glsl', 'debug_lines'),
			pipeline: 'main',
			vertices: LINE_VERTICES,
		};
		// The debug views draw meshes in place of every material, so they draw the prepass too.
		templates[TEMPLATE_DEBUG_VIEW] = mesh(debugShader('glsl', 'debug_view'));
		templates[TEMPLATE_LIGHT_MAP_VIEW] = mesh(debugShader('glsl', 'light_map_view'));
		templates[TEMPLATE_LIGHT_MAP_VIEW_MAPS] = mesh(debugShader('glsl', 'light_map_view_maps'));
		templates[TEMPLATE_DEBUG_LIT_CHANNEL] = mesh(debugShader('glsl', 'debug_lit_channel'));
		templates[TEMPLATE_DEBUG_LIT_CHANNEL_MAPS] = mesh(
			debugShader('glsl', 'debug_lit_channel_maps'),
		);
		templates[TEMPLATE_MOTION_VIEW] = {
			shader: debugShader('glsl', 'motion_view'),
			pipeline: 'main',
		};
	}
	return templates;
}

/**
 * A program of the mip shader, from the shaders the device loaded: `main` draws a mip level of a
 * texture array's layer from the level before it, `copy` copies a level of a layer, and `scale`
 * draws a texture into a corner of another at a size of its own.
 */
export function mipmapTemplate(
	shaders: DeviceShaders,
	pipeline: 'main' | 'copy' | 'scale',
): GlslTemplate {
	return { shader: shaders.mipmap, pipeline };
}

/** The lighting that each context's page left out of its shaders (`createEngine`'s `leaveOut`). */
const leftOut = new WeakMap<WebGL2RenderingContext, readonly LeftOutPart[]>();

/** Makes the programs of `gl` compile without the code of `parts`, from the next program on. */
export function leaveOutOf(gl: WebGL2RenderingContext, parts: readonly LeftOutPart[]): void {
	leftOut.set(gl, parts);
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
	const shader = gl.createShader(type);
	if (!shader) throw new Error('WebGL2 could not create a shader');
	const parts = leftOut.get(gl);
	gl.shaderSource(shader, parts?.length ? leaveOutGlsl(source, parts) : source);
	gl.compileShader(shader);
	return shader;
}

function created(gl: WebGL2RenderingContext): WebGLProgram {
	const program = gl.createProgram();
	if (!program) throw new Error('WebGL2 could not create a program');
	return program;
}

/**
 * Starts compiling a program's two shaders, each source with `tail` added, and linking them into
 * `program`.
 */
function link(
	gl: WebGL2RenderingContext,
	source: GlslProgram,
	tail: string,
	program = created(gl),
): { program: WebGLProgram; shaders: WebGLShader[] } {
	const shaders = [
		compile(gl, gl.VERTEX_SHADER, source.vertex.source + tail),
		compile(gl, gl.FRAGMENT_SHADER, source.fragment.source + tail),
	];
	for (const shader of shaders) gl.attachShader(program, shader);
	gl.linkProgram(program);
	return { program, shaders };
}

/**
 * What a program draws in place of its template's shading. A `mask` draws the depth prepass's surface
 * term, the bounce light's diffuse share: the template's own mask build where it has one, else the
 * prepass fragment that writes one. The `clouds` program shades a surface that takes the shadows of
 * the sky's clouds and no other.
 */
export type ProgramRole = 'mask' | 'clouds' | undefined;

/** The role of the program of a create command whose operands start with its id at `a`. */
export function programRole(words: Uint32Array, a: number): ProgramRole {
	// The bounce light's surface term is the one `r8unorm` color target that a mesh template draws.
	if (words[a + 3] === FORMAT_R8_UNORM) return 'mask';
	return cloudsOnly(words[a + 2] as number, words[a + 6] as number) ? 'clouds' : undefined;
}

/** The key of a program among the programs of a backend's pipelines. */
export function programKey(template: number, permutation: number, role: ProgramRole): string {
	return `${template} ${permutation}${role ? ` ${role}` : ''}`;
}

/**
 * Starts compiling and linking a template's program, in the shader variant that the permutation
 * bits pick, without waiting for the result. A mesh template's prepass program pairs the vertex
 * shader of its build with the prepass's fragment shader. `role` names what else it draws: a
 * `mask` draws the depth prepass's surface term, the bounce light's diffuse share. A prepass program
 * of a pair that drops fragments always takes the mask build, whose fragment drops the fragments
 * that the shading drops, with or without the surface term; its vertex shader is the shading
 * program's, so the two find the same depth. With `waits`, the program compiles once `startProgram`
 * runs. `sunJoin` gives a shader that reads the sun's shadow its soft edges.
 */
export function createProgram(
	gl: WebGL2RenderingContext,
	template: GlslTemplate,
	permutation: number,
	role?: ProgramRole,
	waits = false,
	sunJoin?: SunJoin,
): Program {
	const clouds = role === 'clouds';
	const shaded = sunJoin?.buildOf(permutation, clouds) ?? permutation;
	const build = buildPermutation(template, shaded);
	const variant = variantFor(template.shader, build, 'glsl');
	const cutout =
		build !== shaded && (permutation & (PERMUTATION_ALPHA_MASK | PERMUTATION_LOD_FADE)) !== 0;
	if (cutout && variant?.glsl && variant.glsl.mask === undefined)
		throw new Error(`a mesh template without a mask build draws the cut-out prepass of ${build}`);
	const maskPipeline = (role === 'mask' || cutout) && variant?.glsl?.mask !== undefined;
	const picked = variant?.glsl?.[maskPipeline ? 'mask' : template.pipeline];
	const shading = picked && (sunJoin?.glsl(picked, clouds) ?? picked);
	const source =
		shading && build !== shaded && !maskPipeline
			? { ...shading, fragment: PREPASS_FRAGMENT }
			: shading;
	if (!source)
		throw new MissingVariantError(
			listedWord(build),
			`a render pipeline template: ${missingVariant(build)}`,
		);
	const { program, shaders } = waits ? { program: created(gl), shaders: [] } : link(gl, source, '');
	return {
		program,
		source,
		defined: template,
		shaders,
		...(waits && { waiting: true }),
		firstInstance: null,
		firstInstanceValue: 0,
		textureUnits: [],
		ready: false,
		background: false,
	};
}

/** Starts the compile of a program that waits for its turn. A program that does not wait keeps on. */
export function startProgram(gl: WebGL2RenderingContext, p: Program): void {
	if (!p.waiting) return;
	p.waiting = undefined;
	if (DEV) p.startedAt = performance.now();
	p.shaders = link(gl, p.source, p.relinks ? RELINK_TAIL : '', p.program).shaders;
}

/**
 * The most programs that compile at the same time in the background. Safari on iOS compiles them
 * one after another in its GPU process. With tens under way, the next command that asks for an
 * answer waits until most are done, and holds the page's thread for seconds. With this many, each
 * answer comes at once.
 */
export const COMPILES_AT_ONCE = 6;

/** How often the queue looks for finished compiles while no frame does, in ms. */
const QUEUE_LOOK_MS = 16;

/**
 * The programs that wait for their turn to compile, in one of two modes, by the context:
 *
 * - In the background, where the context has `KHR_parallel_shader_compile`: a few compile at the
 *   same time, in the order they came. The queue looks for finished ones by itself, so the
 *   compiles go on while a setup runs and no frame draws.
 * - In steps, where the context compiles each program in the foreground: none starts by itself.
 *   The backend takes them one at a time between frames (`next`), those that a prepared frame
 *   draws with first (`want`), so a slow compile holds at most one frame.
 *
 * In either mode a program that a frame waits for goes ahead of the others, and the early ones,
 * which no pipeline has taken yet, come last.
 */
export class ProgramQueue {
	private readonly running: Program[] = [];
	private readonly waiting: Program[] = [];
	/** In steps, the waiting programs that a prepared frame draws with: the frames wait for these. */
	private readonly wanted: Program[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;

	/**
	 * A queue on `gl` that compiles in the background when `completed`, the extension's completion
	 * status, is given, and in steps otherwise.
	 */
	constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly completed: number | undefined,
		private readonly times?: BuildTimes,
	) {}

	/** True where the context compiles in the background. */
	get background(): boolean {
		return this.completed !== undefined;
	}

	/** In steps, the programs that wait and that no prepared frame has drawn with yet. */
	get waitingCount(): number {
		return this.waiting.length;
	}

	/** In steps, the waiting programs that a prepared frame draws with. */
	get wantedCount(): number {
		return this.wanted.length;
	}

	/**
	 * In steps, moves a waiting program that a prepared frame draws with ahead of the rest, and the
	 * frames wait for it. False when it does not wait here.
	 */
	want(p: Program): boolean {
		const at = this.waiting.indexOf(p);
		if (at < 0) return false;
		this.waiting.splice(at, 1);
		this.wanted.push(p);
		return true;
	}

	/**
	 * In steps, takes the next program to compile: one that a prepared frame draws with, else, with
	 * `any`, the first that waits.
	 */
	next(any: boolean): Program | undefined {
		return this.wanted.shift() ?? (any ? this.waiting.shift() : undefined);
	}

	/** In steps, takes every program that a prepared frame draws with. */
	takeWanted(): Program[] {
		return this.wanted.splice(0);
	}

	/** Adds a program made with `waits`, and starts it when there is room. */
	add(p: Program): void {
		this.wait(p);
		this.fill();
	}

	/** Puts a program that a frame now waits for ahead of the early ones that wait. */
	hurry(p: Program): void {
		if (!p.waiting) return;
		const at = this.waiting.indexOf(p);
		if (at >= 0) this.waiting.splice(at, 1);
		this.wait(p);
		this.fill();
	}

	/** Follows a program whose compile started again outside the queue. */
	follow(p: Program): void {
		this.running.push(p);
	}

	/** True when `test` holds for a program of the queue that waits or compiles. */
	some(test: (p: Program) => boolean): boolean {
		return this.wanted.some(test) || this.waiting.some(test) || this.running.some(test);
	}

	/** True while a program of the queue waits or compiles. */
	has(p: Program): boolean {
		return p.waiting === true || this.running.includes(p);
	}

	/** Drops the finished programs and starts as many of the waiting ones. */
	look(): void {
		const { gl, running, completed } = this;
		if (running.length === 0 || completed === undefined) return;
		let kept = 0;
		for (const p of running)
			if (!p.ready && gl.getProgramParameter(p.program, completed) !== true) running[kept++] = p;
			else if (DEV && this.times && p.objects && p.startedAt !== undefined)
				this.times.note(p.objects.template, performance.now() - p.startedAt);
		if (kept === running.length) return;
		running.length = kept;
		this.fill();
	}

	/** Forgets a program that is deleted, or that compiles now outside its turn. */
	remove(p: Program): void {
		for (const list of [this.running, this.waiting, this.wanted]) {
			const at = list.indexOf(p);
			if (at >= 0) list.splice(at, 1);
		}
	}

	/** Forgets every program, and starts no more. */
	clear(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
		this.running.length = 0;
		this.waiting.length = 0;
		this.wanted.length = 0;
	}

	/** Puts a program behind those that wait, or ahead of the early ones when a frame needs it. */
	private wait(p: Program): void {
		const at = p.early ? -1 : this.waiting.findIndex((other) => other.early);
		if (at < 0) this.waiting.push(p);
		else this.waiting.splice(at, 0, p);
	}

	/**
	 * Starts as many waiting programs as there is room for, in the background. A lost context makes
	 * no shader, and the engine's recovery then replaces the queue with its backend, so the rest stay
	 * where they are. In steps, the backend starts each.
	 */
	private fill(): void {
		if (!this.background) return;
		while (this.running.length < COMPILES_AT_ONCE && !this.gl.isContextLost()) {
			const next = this.waiting.shift();
			if (!next) break;
			// A program that a draw needed at once started then, and may be done.
			if (!next.waiting) continue;
			startProgram(this.gl, next);
			this.running.push(next);
		}
		if (this.waiting.length === 0 || this.timer !== undefined || this.gl.isContextLost()) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.look();
			this.fill();
		}, QUEUE_LOOK_MS);
	}
}

/**
 * A stand-in for a program of a mesh template whose shader variant the loaded set lacks. Its draws
 * draw nothing, as a program that the driver refused twice does, so the rest of the scene draws.
 */
export function refusedProgram(
	gl: WebGL2RenderingContext,
	template: number,
	permutation: number,
): Program {
	const program = gl.createProgram();
	if (!program) throw new Error('WebGL2 could not create a program');
	return {
		program,
		source: {
			vertex: { source: '', uniformBlocks: [], textures: [] },
			fragment: { source: '', uniformBlocks: [], textures: [] },
		} as unknown as GlslProgram,
		shaders: [],
		firstInstance: null,
		firstInstanceValue: 0,
		textureUnits: [],
		ready: true,
		background: false,
		objects: { template, permutation, refused: true },
	};
}

/** The head of a uniform declaration, with the text between it and the declaration's end. */
const DECLARATION = /^\s*(?:layout\([^)]*\)\s*)?uniform\b([^;{]*)/gm;

/** A word of a declaration, which is a name that the source declares. */
const WORD = /[A-Za-z_][A-Za-z0-9_]*/g;

/**
 * The names that a GLSL source declares as uniforms or uniform blocks. One walk of the source
 * answers every name, so a check over a program's whole reflection costs a scan beside a scan
 * rather than a scan for each name it asks about.
 */
export function declaredUniforms(source: string): Set<string> {
	const names = new Set<string>();
	DECLARATION.lastIndex = 0;
	for (let match = DECLARATION.exec(source); match !== null; match = DECLARATION.exec(source))
		for (const word of (match[1] ?? '').match(WORD) ?? []) names.add(word);
	return names;
}

/**
 * Whether a GLSL stage declares a uniform or a uniform block of this name. A driver may remove a
 * declared uniform that the program never reads, as GLSL allows, so a linked program can lack a
 * name that its source declares. A check over many names reads [`declaredUniforms`] once instead.
 */
export function declaresUniform(source: string, name: string): boolean {
	return declaredUniforms(source).has(name);
}

/**
 * The part of a link log that tells of Safari's random Metal fault: its translator now and then
 * writes Metal that does not compile from GLSL that links at the next try (see "Browser faults" in
 * the maintainer notes).
 */
export const METAL_FAULT = 'MSL compilation error';

/**
 * The comment that the second link adds to the end of each source. A browser that keeps translated
 * shaders by their source then translates them afresh.
 */
export const RELINK_TAIL = '\n// null3d: second link\n';

/** True when the program's link failed with Safari's random Metal fault. */
export function metalFault(gl: WebGL2RenderingContext, p: Program): boolean {
	return gl.getProgramInfoLog(p.program)?.includes(METAL_FAULT) === true;
}

/**
 * Starts the second link of a program whose link failed with Safari's random Metal fault: it
 * deletes the GL program and its shaders, and links the sources again into a new GL program. With
 * `waits`, the link starts once `startProgram` runs.
 */
export function relink(gl: WebGL2RenderingContext, p: Program, waits = false): void {
	for (const shader of p.shaders) gl.deleteShader(shader);
	gl.deleteProgram(p.program);
	if (waits) {
		p.program = created(gl);
		p.shaders = [];
		p.relinks = true;
		p.waiting = true;
		return;
	}
	const relinked = link(gl, p.source, RELINK_TAIL);
	p.program = relinked.program;
	p.shaders = relinked.shaders;
}

/**
 * The logs of a program whose link failed: the program's own, and each shader's that has one. A
 * shader that failed to compile gives the program a log that says only so, and the shader's log
 * names each error with its line. Call it before the shaders are deleted.
 */
export function linkLogs(gl: WebGL2RenderingContext, p: Program): string {
	return [gl.getProgramInfoLog(p.program), ...p.shaders.map((s) => gl.getShaderInfoLog(s))]
		.filter((log) => log)
		.join('\n');
}

/** A program whose link the driver refused, with the logs of its program and shaders. */
export class LinkFailure extends Error {}

/** The error of a program whose link failed, with the logs of its program and shaders. */
function linkError(gl: WebGL2RenderingContext, p: Program, attempt: string): Error {
	return new LinkFailure(`a WebGL2 program failed to link${attempt}: ${linkLogs(gl, p)}`);
}

/**
 * The texture units that the stages of a program read, as triples of the unit, the slot where bind
 * groups leave the unit's texture and the slot of the sampler it reads with, or `NO_SAMPLER`. Units
 * count from 0, in the order the stages visit their textures, and a texture that both stages read
 * takes one unit. A texture that `locationOf` gives no uniform, as the driver drops for one that a
 * program never reads, needs no unit. `setUnit` gives each texture the unit that it reads.
 */
export function textureUnitsOf(
	source: GlslProgram,
	locationOf: (name: string) => WebGLUniformLocation | null,
	setUnit?: (location: WebGLUniformLocation, unit: number) => void,
): number[] {
	const textureUnits: number[] = [];
	for (const stage of [source.vertex, source.fragment]) {
		for (const texture of stage.textures) {
			const location = locationOf(texture.name);
			if (!location) continue;
			const slot = slotOf(texture.group, texture.binding);
			const sampler = texture.sampler;
			const samplerSlot = sampler ? slotOf(sampler.group, sampler.binding) : NO_SAMPLER;
			let known = -1;
			for (let k = 0; k < textureUnits.length; k += 3) if (textureUnits[k + 1] === slot) known = k;
			if (known < 0) {
				known = textureUnits.length;
				textureUnits.push(known / 3, slot, samplerSlot);
			} else if (textureUnits[known + 2] !== samplerSlot) {
				throw new Error('a WebGL2 program samples one texture with two samplers');
			}
			setUnit?.(location, textureUnits[known] as number);
		}
	}
	if (textureUnits.length / 3 > UPLOAD_UNIT)
		throw new Error(`a WebGL2 program reads ${textureUnits.length / 3} textures, past its units`);
	return textureUnits;
}

/** The unit that the triples from `textureUnitsOf` give a binding, or a refusal when they lack it. */
export function textureUnitOf(units: readonly number[], group: number, binding: number): number {
	const slot = slotOf(group, binding);
	for (let k = 0; k < units.length; k += 3) if (units[k + 1] === slot) return units[k] as number;
	throw new Error(`a WebGL2 program reads no texture at group ${group}, binding ${binding}`);
}

/**
 * Checks the program's link result, binds its uniform blocks to the slots of their WGSL groups and
 * bindings, gives each texture it reads a unit, counting from 0, and sets its vertex shader's
 * depth mapping for the backend's depth mode, once, at its first use. A texture that both stages
 * read takes one unit. A block or texture that the driver removed, because the program never reads
 * it, needs no binding and is skipped. The program is in use afterwards. A link that failed with
 * Safari's random Metal fault is done once more, into a new program, and waited for.
 */
export function prepareProgram(gl: WebGL2RenderingContext, p: Program, depth: DepthSetup): void {
	// The units are counted from the sources, before the device reads them, so a material that
	// asks for too many hears E1209 rather than a link failure that reads as a broken shader.
	const [vertexUnits, fragmentUnits] = stageTextureUnits(gl);
	checkStageUnits(p.source.vertex, 'vertex', vertexUnits);
	checkStageUnits(p.source.fragment, 'fragment', fragmentUnits);
	startProgram(gl, p);
	if (!gl.getProgramParameter(p.program, gl.LINK_STATUS)) {
		if (!metalFault(gl, p)) throw linkError(gl, p, '');
		relink(gl, p);
		if (!gl.getProgramParameter(p.program, gl.LINK_STATUS))
			throw linkError(gl, p, ' twice, the second time after a fault in its Metal');
	}
	for (const shader of p.shaders) {
		gl.detachShader(p.program, shader);
		gl.deleteShader(shader);
	}
	gl.useProgram(p.program);
	for (const stage of [p.source.vertex, p.source.fragment])
		for (const block of stage.uniformBlocks) {
			const index = gl.getUniformBlockIndex(p.program, block.name);
			if (index !== gl.INVALID_INDEX)
				gl.uniformBlockBinding(p.program, index, slotOf(block.group, block.binding));
		}
	p.textureUnits = textureUnitsOf(
		p.source,
		(name) => gl.getUniformLocation(p.program, name),
		(location, unit) => gl.uniform1i(location, unit),
	);
	p.firstInstance = gl.getUniformLocation(p.program, 'naga_vs_first_instance');
	const mapping = gl.getUniformLocation(p.program, DEPTH_MAPPING_UNIFORM);
	if (mapping) gl.uniform2f(mapping, depth.scale, depth.offset);
	p.ready = true;
}

/**
 * What code that loads on first use, such as the texture generators, needs to draw with programs of
 * its own: the context, and a program for a template of one build, linked, with its blocks and
 * textures given units and its depth mapping set. `program` leaves the program in use.
 * `programLater` compiles in the background where the context can, and leaves the program in use
 * that was. `slot` gives the uniform block binding point of each binding, and `unit` the texture
 * unit from which a program of the host reads a binding's texture. The code then imports nothing
 * from the files that the start loads.
 */
export interface ProgramHost {
	readonly gl: WebGL2RenderingContext;
	program(template: GlslTemplate): WebGLProgram;
	programLater(template: GlslTemplate): Promise<WebGLProgram>;
	slot(group: number, binding: number): number;
	unit(program: WebGLProgram, group: number, binding: number): number;
}

/** How often `programLater` asks whether a program that compiles in the background is done. */
const COMPILE_POLL_MS = 4;

/** Fails a request for a program whose context went. */
const contextGone = () => new Error('the WebGL2 context went before the program compiled');

/**
 * The program host of a context that draws in a depth mode, with `KHR_parallel_shader_compile`
 * where the context has it and the device uses it. Once `over` aborts, as the renderer lost or gave
 * up the context, `programLater` fails and leaves its program, which went with the context.
 */
export function programHost(
	gl: WebGL2RenderingContext,
	depth: DepthSetup,
	parallel: KHR_parallel_shader_compile | null = null,
	over?: AbortSignal,
): ProgramHost {
	const linked = new WeakMap<WebGLProgram, Program>();
	return {
		gl,
		program(template) {
			const p = createProgram(gl, template, 0);
			prepareProgram(gl, p, depth);
			linked.set(p.program, p);
			return p.program;
		},
		async programLater(template) {
			if (over?.aborted) throw contextGone();
			const p = createProgram(gl, template, 0);
			while (parallel && !gl.getProgramParameter(p.program, parallel.COMPLETION_STATUS_KHR)) {
				await new Promise((resolve) => setTimeout(resolve, COMPILE_POLL_MS));
				if (over?.aborted) throw contextGone();
			}
			const inUse = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
			prepareProgram(gl, p, depth);
			gl.useProgram(inUse);
			linked.set(p.program, p);
			return p.program;
		},
		slot: slotOf,
		unit(program, group, binding) {
			return textureUnitOf(linked.get(program)?.textureUnits ?? [], group, binding);
		},
	};
}
