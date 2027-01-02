// The engine's render pipeline templates, one row each, which both GPU paths build their pipelines
// from. A row names the template's shader and what its pipelines read. Details of one path, such as
// the states of a pass with two targets, stay in that path's backend.
//
// A new template takes one row here and one constant in `template` of
// `crates/null3d-gpu/src/drawlist.rs`. `template-parity.test.ts` checks the rows against the
// constants, the shader manifest and the groups that Rust's mock backend allows.

import {
	LAYOUT_ACCUMULATE,
	LAYOUT_AO,
	LAYOUT_AO_DEPTH,
	LAYOUT_ATMOSPHERE,
	LAYOUT_BACKGROUND,
	LAYOUT_BACKGROUND_LAYER,
	LAYOUT_BLOOM,
	LAYOUT_BOUNCE,
	LAYOUT_CAPSULE,
	LAYOUT_CLOUD_HISTORY,
	LAYOUT_CLOUDS,
	LAYOUT_CLOUDS_ATMOSPHERE,
	LAYOUT_DECAL_DEPTH,
	LAYOUT_DECAL_DEPTH_MS,
	LAYOUT_DECAL_FRAME,
	LAYOUT_DEPTH,
	LAYOUT_DOF_COMPOSITE,
	LAYOUT_EFFECT,
	LAYOUT_EFFECT_DEPTH_MS,
	LAYOUT_FINAL,
	LAYOUT_FINAL_BLOOM,
	LAYOUT_FRAME,
	LAYOUT_MATERIAL_MAPS,
	LAYOUT_MOMENT_COMPOSITE,
	LAYOUT_MOMENT_DEPTH_MS,
	LAYOUT_MOMENT_FRAME,
	LAYOUT_MOMENT_SMAA_BLEND,
	LAYOUT_MOMENT_SMAA_EDGES,
	LAYOUT_MOMENT_SMAA_RESOLVE,
	LAYOUT_MOTION_FRAME,
	LAYOUT_PARTICLE,
	LAYOUT_PARTICLE_FRAME,
	LAYOUT_PARTICLE_SCENE_DEPTH,
	LAYOUT_SSR_REDUCE,
	LAYOUT_SSR_TRACE,
	LAYOUT_SUBSURFACE_BLUR,
	LAYOUT_SUBSURFACE_COMPOSITE,
	LAYOUT_TAA,
	LAYOUT_TEXTURES,
	LAYOUT_TRANSMISSION_COPY_MS,
	LAYOUT_VIEW_COPY,
	LAYOUT_WEIGHTED_COMPOSITE,
	LAYOUT_WEIGHTED_DEPTH_MS,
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
	TEMPLATE_INSTANCED_LIT_LOOKUP,
	TEMPLATE_INSTANCED_STANDARD_MAPS,
	TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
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
	TEMPLATE_OVERLAY_SPRITE,
	TEMPLATE_OVERLAY_SPRITE_MAP,
	TEMPLATE_OVERLAY_UNLIT,
	TEMPLATE_OVERLAY_UNLIT_MAP,
	TEMPLATE_PARTICLE,
	TEMPLATE_PARTICLE_DEPTH,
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
} from '../generated/gpu';
import type { DeviceShaders, ShaderVariants } from '../generated/shaders';
import { CAPSULE_RECORDS } from './capsule-records';
import type { DebugShaderName } from './debug-shaders';
import { LINE_VERTICES } from './line-vertices';
import { PARTICLE_RECORDS, STRIP_RECORDS, STRIP_RECORDS_WEBGL2 } from './particle-records';

/** What both GPU paths know of one render pipeline template. */
export interface TemplateRow {
	/** The template's id. */
	readonly template: number;
	/** A name for the browser's messages. */
	readonly label: string;
	/** The bind group layout of each group, by layout id, from group 0 on. */
	readonly layouts: readonly number[];
	/**
	 * For a template whose builds may read a multisampled depth: the layouts of those builds, the
	 * pipelines whose permutation has the DEPTH_MULTISAMPLED bit.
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
	 * For a template that draws from a vertex buffer of its own, not from a mesh: the layout of the
	 * buffer in slot 0. WebGL2 reads a strip's records through one such layout; WebGPU binds the
	 * buffers that [`recordBuffers`](#recordbuffers) names.
	 */
	readonly vertices?: GPUVertexBufferLayout;
	/**
	 * For a template whose WebGPU pipeline binds more than one vertex buffer of records: the layouts
	 * of the buffers in slot order, in place of [`vertices`](#vertices).
	 */
	readonly recordBuffers?: readonly GPUVertexBufferLayout[];
	/**
	 * True for the motion template, which reads each vertex's place in the last frame from vertex
	 * buffer slot 2 at location 4: the last frame's copy of a skinned region, or the mesh's own
	 * vertices.
	 */
	readonly lastVertices?: boolean;
	/** True for a template whose shaders take the `scatter` part (`gpu/part-joiner.ts`). */
	readonly scatters?: boolean;
	/**
	 * True for a template whose pipelines draw the depth prepass with their own vertex shader: a
	 * sprite's, or a custom material's, whose vertex offset may move its vertices. The core asks for
	 * the depth template's pipeline instead where a custom material has no offset. A pipeline
	 * with the prepass bit then takes the build without the bit, and a fragment shader that writes
	 * nothing.
	 */
	readonly ownPrepass?: boolean;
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
	/**
	 * True for particles, which are no objects of the scene. When the driver refuses one of their
	 * pipelines twice, their draws draw nothing and the frames go on, as an object's do. A template
	 * that draws meshes skips so without the flag.
	 */
	readonly skipsRefused?: boolean;
	/**
	 * On WebGL2, true for a template that draws meshes, whose pipelines with the `PREPASS` bit draw
	 * the depth prepass: with the vertex shader of the template's build without that bit, and a
	 * fragment shader that writes nothing. A pair that drops fragments, by its mask or by its level
	 * fade's dither, draws with that build's mask program instead, whose fragment drops the same
	 * ones.
	 */
	readonly meshPrepass?: boolean;
	/**
	 * On WebGL2, true for a template that draws the scene's objects, whose builds vary with each
	 * material's features, so a scene draws with a few of the builds that a shader's files hold.
	 */
	readonly objects?: boolean;
	/**
	 * On WebGL2, for a template whose builds compile ahead of the pipelines that take them, once a
	 * preload has brought their file: when they start.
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

/** The render pipeline that a template draws with: one of its shader's, `main` where a row names none. */
type PipelineOf<Shader> =
	Shader extends ShaderVariants<infer Name>
		? 'main' extends Name
			? { readonly pipeline?: Name }
			: { readonly pipeline: Name }
		: never;

/** The row of a template whose shader loads by device. */
export type EngineTemplate = {
	[Name in keyof DeviceShaders]: TemplateRow & { readonly shader: Name } & PipelineOf<
			DeviceShaders[Name]
		>;
}[keyof DeviceShaders];

/** The row of a template that only development builds have. */
export interface DebugTemplate extends TemplateRow {
	readonly shader: DebugShaderName;
}

/** The engine's render pipeline templates. */
export const ENGINE_TEMPLATES: readonly EngineTemplate[] = [
	// The materials' meshes. The lookup builds take the `scatter` part, for light under the surface.
	// Masked and fading pairs of the standard and basic materials draw the prepass with the mask entry
	// of the build that shades them.
	{
		template: TEMPLATE_INSTANCED_LIT,
		label: 'mesh lit',
		shader: 'lit',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_LIT_LOOKUP,
		label: 'mesh lit lookup',
		shader: 'lit',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		scatters: true,
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_UNLIT,
		label: 'mesh unlit',
		shader: 'unlit',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0],
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_TEXCOORDS,
		label: 'mesh texcoords',
		shader: 'texcoords',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 2],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_UNLIT_MAP,
		label: 'mesh unlit map',
		shader: 'unlit_map',
		layouts: [LAYOUT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2, 3],
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_STANDARD_MAPS,
		label: 'mesh standard maps',
		shader: 'standard_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_INSTANCED_STANDARD_MAPS_LOOKUP,
		label: 'mesh standard maps lookup',
		shader: 'standard_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
		scatters: true,
		prepassMaskEntry: true,
		meshPrepass: true,
		objects: true,
	},
	// The shadow casters, and the masks that draw as casters do. Only the masked depth casters need a
	// fragment stage without a color target: it drops the fragments that their alpha cuts.
	{
		template: TEMPLATE_SHADOW_DEPTH,
		label: 'mesh shadow depth',
		shader: 'shadow_depth',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
		objects: true,
	},
	{
		template: TEMPLATE_SHADOW_CUTOUT,
		label: 'mesh shadow cutout',
		shader: 'shadow_cutout',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
		depthFragment: true,
		objects: true,
	},
	{
		template: TEMPLATE_SHADOW_CUTOUT_MAP,
		label: 'mesh shadow cutout map',
		shader: 'shadow_cutout_map',
		layouts: [LAYOUT_DEPTH, LAYOUT_TEXTURES],
		meshLocations: [0, 1, 2, 3],
		depthFragment: true,
		objects: true,
	},
	{
		template: TEMPLATE_SHADOW_TINT,
		label: 'mesh shadow tint',
		shader: 'shadow_tint',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
		objects: true,
	},
	{
		template: TEMPLATE_SHADOW_TINT_CUTOUT,
		label: 'mesh shadow tint cutout',
		shader: 'shadow_tint_cutout',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
		objects: true,
	},
	{
		template: TEMPLATE_SHADOW_TINT_CUTOUT_MAP,
		label: 'mesh shadow tint cutout map',
		shader: 'shadow_tint_cutout_map',
		layouts: [LAYOUT_DEPTH, LAYOUT_TEXTURES],
		meshLocations: [0, 1, 2, 3],
		objects: true,
	},
	{
		template: TEMPLATE_OUTLINE_MASK,
		label: 'mesh outline mask',
		shader: 'outline_mask',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
		objects: true,
	},
	{
		template: TEMPLATE_TONE_MASK,
		label: 'mesh tone mask',
		shader: 'tone_mask',
		layouts: [LAYOUT_DEPTH],
		meshLocations: [0, 1],
	},
	// The light that scatters under skin, drawn with the material's own groups.
	{
		template: TEMPLATE_SUBSURFACE,
		label: 'mesh subsurface',
		shader: 'subsurface',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_SUBSURFACE_MAPS,
		label: 'mesh subsurface maps',
		shader: 'subsurface_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
		meshPrepass: true,
		objects: true,
	},
	// GPU picking: the objects' ids, then one triangle over the render size that copies the id target
	// that the device resolved.
	{
		template: TEMPLATE_PICK,
		label: 'mesh pick',
		shader: 'pick',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0],
		objects: true,
	},
	{
		template: TEMPLATE_PICK_MAPS,
		label: 'mesh pick maps',
		shader: 'pick_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 2, 3],
		objects: true,
	},
	{
		template: TEMPLATE_PICK_TEXTURE_MAPS,
		label: 'mesh pick texture maps',
		shader: 'pick_texture_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2, 3],
		objects: true,
	},
	{
		template: TEMPLATE_PICK_RESOLVE,
		label: 'pick resolve',
		shader: 'pick_resolve',
		layouts: [LAYOUT_VIEW_COPY],
	},
	// Sprites turn their quads to face the camera, so their prepass draws with their own vertex shader.
	{
		template: TEMPLATE_SPRITE,
		label: 'mesh sprite',
		shader: 'sprite',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 2],
		ownPrepass: true,
		meshPrepass: true,
		early: 'play',
	},
	{
		template: TEMPLATE_SPRITE_MAP,
		label: 'mesh sprite map',
		shader: 'sprite_map',
		layouts: [LAYOUT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2],
		ownPrepass: true,
		meshPrepass: true,
		early: 'play',
	},
	// The basic material and sprites on an overlay, in the canvas pass after the final pass.
	{
		template: TEMPLATE_OVERLAY_UNLIT,
		label: 'mesh overlay unlit',
		shader: 'overlay_unlit',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0],
		objects: true,
	},
	{
		template: TEMPLATE_OVERLAY_UNLIT_MAP,
		label: 'mesh overlay unlit map',
		shader: 'overlay_unlit_map',
		layouts: [LAYOUT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2, 3],
		objects: true,
	},
	{
		template: TEMPLATE_OVERLAY_SPRITE,
		label: 'mesh overlay sprite',
		shader: 'overlay_sprite',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 2],
	},
	{
		template: TEMPLATE_OVERLAY_SPRITE_MAP,
		label: 'mesh overlay sprite map',
		shader: 'overlay_sprite_map',
		layouts: [LAYOUT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2],
	},
	// Wide lines.
	{
		template: TEMPLATE_LINE,
		label: 'mesh line',
		shader: 'line',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0],
		early: 'play',
	},
	{
		template: TEMPLATE_LINE_LIT,
		label: 'mesh lit line',
		shader: 'line_lit',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0],
		early: 'play',
	},
	// The moment layer's colour builds draw meshes with their own shader entries, so that their builds
	// load with the layer alone.
	{
		template: TEMPLATE_MOMENT_LIT,
		label: 'mesh moment lit',
		shader: 'moment_lit',
		layouts: [LAYOUT_MOMENT_FRAME],
		meshLocations: [0, 1],
	},
	{
		template: TEMPLATE_MOMENT_STANDARD_MAPS,
		label: 'mesh moment standard maps',
		shader: 'moment_standard_maps',
		layouts: [LAYOUT_MOMENT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
	},
	{
		template: TEMPLATE_MOMENT_UNLIT,
		label: 'mesh moment unlit',
		shader: 'moment_unlit',
		layouts: [LAYOUT_MOMENT_FRAME],
		meshLocations: [0],
	},
	{
		template: TEMPLATE_MOMENT_UNLIT_MAP,
		label: 'mesh moment unlit map',
		shader: 'moment_unlit_map',
		layouts: [LAYOUT_MOMENT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2, 3],
	},
	{
		template: TEMPLATE_MOMENT_SPRITE,
		label: 'mesh moment sprite',
		shader: 'moment_sprite',
		layouts: [LAYOUT_MOMENT_FRAME],
		meshLocations: [0, 2],
	},
	{
		template: TEMPLATE_MOMENT_SPRITE_MAP,
		label: 'mesh moment sprite map',
		shader: 'moment_sprite_map',
		layouts: [LAYOUT_MOMENT_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0, 2],
	},
	// Decals: their frame group, the maps' where the build samples them, then the scene's depth. They
	// read the position of the box's corners alone, and draw in a pass of their own, never in the depth
	// prepass.
	{
		template: TEMPLATE_DECAL,
		label: 'mesh decal',
		shader: 'decal',
		layouts: [LAYOUT_DECAL_FRAME, LAYOUT_DECAL_DEPTH],
		multisampledLayouts: [LAYOUT_DECAL_FRAME, LAYOUT_DECAL_DEPTH_MS],
		meshLocations: [0],
		early: 'play',
	},
	{
		template: TEMPLATE_DECAL_MAPS,
		label: 'mesh decal maps',
		shader: 'decal_maps',
		layouts: [LAYOUT_DECAL_FRAME, LAYOUT_MATERIAL_MAPS, LAYOUT_DECAL_DEPTH],
		multisampledLayouts: [LAYOUT_DECAL_FRAME, LAYOUT_MATERIAL_MAPS, LAYOUT_DECAL_DEPTH_MS],
		meshLocations: [0],
		early: 'play',
	},
	// The motion of moving objects: the last frame's matrices after each instance's copy, and the last
	// frame's place of each vertex in slot 2. Masked builds read the texture coordinates and the base
	// color map, whose group, or a blank one's, every build binds.
	{
		template: TEMPLATE_MOTION,
		label: 'mesh motion',
		shader: 'motion',
		layouts: [LAYOUT_MOTION_FRAME, LAYOUT_TEXTURES],
		meshLocations: [0],
		maskLocations: [2, 3],
		lastVertices: true,
		objects: true,
	},
	// Particles read their system's records, one for each instance. The soft particles' depth copy
	// reads the opaque depth: WebGL2's backend keeps a copy of one sample of a multisampled depth target
	// that a shader reads, so WebGL2 has no template here, or below, for a multisampled depth.
	{
		template: TEMPLATE_PARTICLE,
		label: 'particles',
		shader: 'particle',
		layouts: [LAYOUT_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH],
		vertices: PARTICLE_RECORDS,
		skipsRefused: true,
		objects: true,
	},
	{
		template: TEMPLATE_PARTICLE_MAP,
		label: 'particles map',
		shader: 'particle_map',
		layouts: [LAYOUT_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH, LAYOUT_TEXTURES],
		vertices: PARTICLE_RECORDS,
		skipsRefused: true,
		objects: true,
		early: 'start',
	},
	{
		template: TEMPLATE_PARTICLE_LIT,
		label: 'lit particles',
		shader: 'particle_lit',
		layouts: [LAYOUT_PARTICLE_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH],
		vertices: PARTICLE_RECORDS,
		skipsRefused: true,
		objects: true,
	},
	{
		template: TEMPLATE_PARTICLE_LIT_MAP,
		label: 'lit particles map',
		shader: 'particle_lit_map',
		layouts: [LAYOUT_PARTICLE_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH, LAYOUT_TEXTURES],
		vertices: PARTICLE_RECORDS,
		skipsRefused: true,
		objects: true,
		early: 'start',
	},
	{
		template: TEMPLATE_PARTICLE_STRIP,
		label: 'particle strip',
		shader: 'particle_strip',
		layouts: [LAYOUT_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH],
		vertices: STRIP_RECORDS_WEBGL2,
		recordBuffers: STRIP_RECORDS,
		skipsRefused: true,
		objects: true,
	},
	{
		template: TEMPLATE_PARTICLE_STRIP_LIT,
		label: 'lit strip',
		shader: 'particle_strip_lit',
		layouts: [LAYOUT_PARTICLE_FRAME, LAYOUT_PARTICLE, LAYOUT_PARTICLE_SCENE_DEPTH],
		vertices: STRIP_RECORDS_WEBGL2,
		recordBuffers: STRIP_RECORDS,
		skipsRefused: true,
		objects: true,
	},
	{
		template: TEMPLATE_PARTICLE_DEPTH,
		label: 'particle depth',
		shader: 'particle_depth',
		layouts: [LAYOUT_VIEW_COPY],
	},
	// The final pass, and bloom's steps.
	{ template: TEMPLATE_FINAL, label: 'final', shader: 'final', layouts: [LAYOUT_FINAL] },
	{
		template: TEMPLATE_FINAL_BLOOM,
		label: 'final bloom',
		shader: 'final',
		layouts: [LAYOUT_FINAL_BLOOM],
	},
	{ template: TEMPLATE_BLOOM, label: 'bloom', shader: 'bloom', layouts: [LAYOUT_BLOOM] },
	// Ambient occlusion, and the capsule shadows drawn into it: one box around each capsule's reach,
	// from the capsule's own record.
	{
		template: TEMPLATE_AO_DEPTH,
		label: 'ao depth',
		shader: 'ao',
		pipeline: 'depth',
		layouts: [LAYOUT_AO_DEPTH],
	},
	{
		template: TEMPLATE_AO,
		label: 'ao horizon',
		shader: 'ao',
		pipeline: 'horizon',
		layouts: [LAYOUT_AO],
	},
	{
		template: TEMPLATE_AO_DENOISE,
		label: 'ao denoise',
		shader: 'ao',
		pipeline: 'denoise',
		layouts: [LAYOUT_AO],
	},
	{
		template: TEMPLATE_CAPSULE,
		label: 'capsule shadows',
		shader: 'capsule',
		layouts: [LAYOUT_CAPSULE],
		vertices: CAPSULE_RECORDS,
	},
	// Screen-space reflections and bounce light.
	{
		template: TEMPLATE_SSR_REDUCE,
		label: 'ssr reduce',
		shader: 'ssr_reduce',
		pipeline: 'reduce',
		layouts: [LAYOUT_SSR_REDUCE],
	},
	{
		template: TEMPLATE_SSR_TRACE,
		label: 'ssr trace',
		shader: 'ssr',
		pipeline: 'trace',
		layouts: [LAYOUT_SSR_TRACE],
	},
	{
		template: TEMPLATE_BOUNCE_TRACE,
		label: 'bounce trace',
		shader: 'bounce',
		pipeline: 'trace',
		layouts: [LAYOUT_BOUNCE],
	},
	{
		template: TEMPLATE_BOUNCE_DENOISE,
		label: 'bounce denoise',
		shader: 'bounce',
		pipeline: 'denoise',
		layouts: [LAYOUT_BOUNCE],
	},
	{
		template: TEMPLATE_BOUNCE_MEASURE,
		label: 'bounce measure',
		shader: 'bounce',
		pipeline: 'measure',
		layouts: [LAYOUT_BOUNCE],
	},
	{
		template: TEMPLATE_BOUNCE_ESTIMATE,
		label: 'bounce estimate',
		shader: 'bounce',
		pipeline: 'estimate',
		layouts: [LAYOUT_BOUNCE],
	},
	// The automatic exposure's downsample path, which WebGL2 and the Low preset meter with. The
	// histogram path is compute pipelines of the WebGPU backend.
	{
		template: TEMPLATE_EXPOSURE_LUMINANCE,
		label: 'exposure cells',
		shader: 'exposure',
		pipeline: 'downsample',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_EXPOSURE_ADAPT,
		label: 'exposure adapt',
		shader: 'exposure',
		pipeline: 'adapt',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_LOCAL_EXPOSURE_LIGHT,
		label: 'local exposure light',
		shader: 'local_exposure',
		pipeline: 'light',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_LOCAL_EXPOSURE_GRID,
		label: 'local exposure grid',
		shader: 'local_exposure',
		pipeline: 'grid',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_LOCAL_EXPOSURE_ATLAS,
		label: 'local exposure atlas',
		shader: 'local_exposure',
		pipeline: 'atlas',
		layouts: [LAYOUT_EFFECT],
	},
	// Depth of field and motion blur.
	{
		template: TEMPLATE_DOF_SETUP,
		label: 'dof setup',
		shader: 'dof',
		pipeline: 'setup',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_DOF_BLUR,
		label: 'dof gather',
		shader: 'dof',
		pipeline: 'gather',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_DOF_FILTER,
		label: 'dof tent',
		shader: 'dof',
		pipeline: 'tent',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_DOF_COMPOSITE,
		label: 'dof composite',
		shader: 'dof',
		pipeline: 'composite',
		layouts: [LAYOUT_DOF_COMPOSITE],
	},
	{
		template: TEMPLATE_MOTION_BLUR_SETUP,
		label: 'motion blur setup',
		shader: 'motion_blur',
		pipeline: 'setup',
		layouts: [LAYOUT_EFFECT],
	},
	{
		template: TEMPLATE_MOTION_BLUR_LONGEST,
		label: 'motion blur longest',
		shader: 'motion_blur',
		pipeline: 'longest',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_MOTION_BLUR_SPREAD,
		label: 'motion blur spread',
		shader: 'motion_blur',
		pipeline: 'spread',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_MOTION_BLUR_GATHER,
		label: 'motion blur gather',
		shader: 'motion_blur',
		pipeline: 'gather',
		layouts: [LAYOUT_DOF_COMPOSITE],
	},
	// The subsurface blur.
	{
		template: TEMPLATE_SUBSURFACE_BLUR,
		label: 'subsurface across',
		shader: 'subsurface_blur',
		pipeline: 'across',
		layouts: [LAYOUT_SUBSURFACE_BLUR],
	},
	{
		template: TEMPLATE_SUBSURFACE_COMPOSITE,
		label: 'subsurface down',
		shader: 'subsurface_blur',
		pipeline: 'down',
		layouts: [LAYOUT_SUBSURFACE_COMPOSITE],
	},
	// The volumetric fog. Its light step reads the camera's frame group, as the background does, then
	// binds as a step of bloom. Its block step and sum bind as steps of bloom too, and its apply step as
	// depth of field's composite, with the summed grid in place of the blurred image.
	{
		template: TEMPLATE_FOG_LIGHT,
		label: 'fog light',
		shader: 'fog_light',
		pipeline: 'light',
		layouts: [LAYOUT_FRAME, LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_FOG_BLOCK,
		label: 'fog block',
		shader: 'fog_volume',
		pipeline: 'block',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_FOG_SUM,
		label: 'fog sum',
		shader: 'fog_volume',
		pipeline: 'sum',
		layouts: [LAYOUT_BLOOM],
	},
	{
		template: TEMPLATE_FOG_APPLY,
		label: 'fog apply',
		shader: 'fog_volume',
		pipeline: 'apply',
		layouts: [LAYOUT_DOF_COMPOSITE],
	},
	// Temporal anti-aliasing, whose copy binds as the copy of a view's image does, and the temporal
	// upscale, which only WebGPU draws.
	{
		template: TEMPLATE_TAA_RESOLVE,
		label: 'taa resolve',
		shader: 'taa',
		pipeline: 'resolve',
		layouts: [LAYOUT_TAA],
	},
	{
		template: TEMPLATE_TAA_COPY,
		label: 'taa copy',
		shader: 'taa_copy',
		layouts: [LAYOUT_VIEW_COPY],
	},
	// The still-camera accumulation's blend, and the copy of the opaque color that surfaces which let
	// light through read.
	{
		template: TEMPLATE_ACCUMULATE,
		label: 'accumulate',
		shader: 'accumulate',
		layouts: [LAYOUT_ACCUMULATE],
	},
	{
		template: TEMPLATE_TRANSMISSION_COPY,
		label: 'transmission copy',
		shader: 'transmission_copy',
		layouts: [LAYOUT_WEIGHTED_COMPOSITE],
		multisampledLayouts: [LAYOUT_TRANSMISSION_COPY_MS],
	},
	// The transparency layers. Their composites read the camera's frame group, whose output settings
	// their 8-bit builds apply, then their own sums. The one-sample layer's composite reads the layer one
	// texel per pixel, as a view's copy reads its image. Each depth copy reads the scene's depth.
	{
		template: TEMPLATE_WEIGHTED_COMPOSITE,
		label: 'weighted composite',
		shader: 'weighted_composite',
		layouts: [LAYOUT_FRAME, LAYOUT_WEIGHTED_COMPOSITE],
	},
	{
		template: TEMPLATE_WEIGHTED_DEPTH,
		label: 'weighted depth',
		shader: 'weighted_depth',
		layouts: [LAYOUT_WEIGHTED_DEPTH_MS],
		depthFragment: true,
	},
	{
		template: TEMPLATE_SINGLE_COMPOSITE,
		label: 'one-sample composite',
		shader: 'single_composite',
		layouts: [LAYOUT_VIEW_COPY],
	},
	{
		template: TEMPLATE_SINGLE_DEPTH,
		label: 'one-sample depth',
		shader: 'single_depth',
		layouts: [LAYOUT_WEIGHTED_DEPTH_MS],
		depthFragment: true,
	},
	{
		template: TEMPLATE_MOMENT_COMPOSITE,
		label: 'moment composite',
		shader: 'moment_composite',
		layouts: [LAYOUT_FRAME, LAYOUT_MOMENT_COMPOSITE],
	},
	{
		template: TEMPLATE_MOMENT_DEPTH,
		label: 'moment depth',
		shader: 'moment_depth',
		layouts: [LAYOUT_MOMENT_DEPTH_MS],
		depthFragment: true,
	},
	{
		template: TEMPLATE_MOMENT_SMAA_EDGES,
		label: 'moment smaa edges',
		shader: 'moment_smaa_edges',
		layouts: [LAYOUT_MOMENT_SMAA_EDGES],
	},
	{
		template: TEMPLATE_MOMENT_SMAA_BLEND,
		label: 'moment smaa blend',
		shader: 'moment_smaa_blend',
		layouts: [LAYOUT_MOMENT_SMAA_BLEND],
	},
	{
		template: TEMPLATE_MOMENT_SMAA_RESOLVE,
		label: 'moment smaa resolve',
		shader: 'moment_smaa_resolve',
		layouts: [LAYOUT_MOMENT_SMAA_RESOLVE],
	},
	// The backgrounds and the physical sky's tables. The star map stands where the clouds' group holds
	// their noise.
	{
		template: TEMPLATE_BACKGROUND,
		label: 'background',
		shader: 'background',
		layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND, LAYOUT_TEXTURES],
		early: 'play',
	},
	{
		template: TEMPLATE_BACKGROUND_CUBE,
		label: 'background cube',
		shader: 'background_cube',
		layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND],
		early: 'play',
	},
	{
		template: TEMPLATE_BACKGROUND_SKY,
		label: 'background sky',
		shader: 'sky',
		layouts: [LAYOUT_FRAME, LAYOUT_BACKGROUND],
		early: 'play',
	},
	{
		template: TEMPLATE_BACKGROUND_ATMOSPHERE,
		label: 'background atmosphere',
		shader: 'sky_physical',
		layouts: [LAYOUT_FRAME, LAYOUT_ATMOSPHERE],
		early: 'play',
	},
	{
		template: TEMPLATE_BACKGROUND_ATMOSPHERE_STARS,
		label: 'background atmosphere stars',
		shader: 'sky_stars',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
		early: 'play',
	},
	{
		template: TEMPLATE_SKY_TABLE,
		label: 'sky tables',
		shader: 'sky_tables',
		layouts: [LAYOUT_ATMOSPHERE],
		early: 'play',
	},
	// The volumetric clouds, blended over the sky, whose own group adds the noise field that the
	// renderer makes at their first use. The layered clouds draw with the same groups, from a shader of
	// their own.
	{
		template: TEMPLATE_BACKGROUND_CLOUDS,
		label: 'background clouds',
		shader: 'sky_volume',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS],
	},
	{
		template: TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE,
		label: 'background clouds atmosphere',
		shader: 'sky_volume_physical',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
	},
	{
		template: TEMPLATE_BACKGROUND_CLOUD_LAYERS,
		label: 'background cloud layers',
		shader: 'sky_volume_layers',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE],
	},
	// The camera's cloud step marches each pixel over the history target and blends the march into its
	// history. In a round of turns another shader first moves the history at every pixel. The camera's
	// draw over the sky then reads the history in place of a march.
	{
		template: TEMPLATE_CLOUD_MARCH,
		label: 'cloud march',
		shader: 'sky_volume',
		pipeline: 'accumulate',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_CLOUD_MARCH_ATMOSPHERE,
		label: 'cloud march atmosphere',
		shader: 'sky_volume_physical',
		pipeline: 'accumulate',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_CLOUD_MARCH_LAYERS,
		label: 'cloud march layers',
		shader: 'sky_volume_layers',
		pipeline: 'accumulate',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_CLOUD_KEPT,
		label: 'cloud kept',
		shader: 'sky_volume',
		pipeline: 'kept',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_CLOUD_KEPT_ATMOSPHERE,
		label: 'cloud kept atmosphere',
		shader: 'sky_volume_physical',
		pipeline: 'kept',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_CLOUD_KEPT_LAYERS,
		label: 'cloud kept layers',
		shader: 'sky_volume_layers',
		pipeline: 'kept',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_BACKGROUND_CLOUDS_HISTORY,
		label: 'background clouds history',
		shader: 'sky_volume',
		pipeline: 'composite',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_BACKGROUND_CLOUDS_ATMOSPHERE_HISTORY,
		label: 'background clouds atmosphere history',
		shader: 'sky_volume_physical',
		pipeline: 'composite',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	{
		template: TEMPLATE_BACKGROUND_CLOUD_LAYERS_HISTORY,
		label: 'background cloud layers history',
		shader: 'sky_volume_layers',
		pipeline: 'composite',
		layouts: [LAYOUT_FRAME, LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUD_HISTORY],
	},
	// The clouds' shadow map, and what the layered clouds store: the shapes of their towers, and their
	// light, whose shader keeps its bindings in group 1 as the clouds' own draw does.
	{
		template: TEMPLATE_CLOUD_SHADOW_LAYERS,
		label: 'cloud shadow map',
		shader: 'cloud_shadow',
		layouts: [LAYOUT_BACKGROUND_LAYER, LAYOUT_CLOUDS_ATMOSPHERE],
	},
	{ template: TEMPLATE_CLOUD_BUBBLES, label: 'cloud towers', shader: 'cloud_bubbles', layouts: [] },
	{
		template: TEMPLATE_CLOUD_LIGHT,
		label: 'cloud light',
		shader: 'cloud_light',
		layouts: [LAYOUT_CLOUDS_ATMOSPHERE, LAYOUT_CLOUDS_ATMOSPHERE],
	},
];

/**
 * The templates of the debug lines, the debug views and the lit channels, which only development
 * builds define. The views draw meshes in place of every material, so they draw the prepass too.
 * The light-map views are the marker of a material that draws no light map, and the views of one
 * that does, which bind the maps as the standard material's maps template does.
 */
export const DEBUG_TEMPLATES: readonly DebugTemplate[] = [
	{
		template: TEMPLATE_DEBUG_LINES,
		label: 'debug lines',
		shader: 'debug_lines',
		layouts: [LAYOUT_FRAME],
		vertices: LINE_VERTICES,
	},
	{
		template: TEMPLATE_DEBUG_VIEW,
		label: 'mesh debug view',
		shader: 'debug_view',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_LIGHT_MAP_VIEW,
		label: 'light map view marker',
		shader: 'light_map_view',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_LIGHT_MAP_VIEW_MAPS,
		label: 'light map view',
		shader: 'light_map_view_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_DEBUG_LIT_CHANNEL,
		label: 'lit channel',
		shader: 'debug_lit_channel',
		layouts: [LAYOUT_FRAME],
		meshLocations: [0, 1],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_DEBUG_LIT_CHANNEL_MAPS,
		label: 'lit channel maps',
		shader: 'debug_lit_channel_maps',
		layouts: [LAYOUT_FRAME, LAYOUT_MATERIAL_MAPS],
		meshLocations: [0, 1, 2, 3],
		meshPrepass: true,
		objects: true,
	},
	{
		template: TEMPLATE_MOTION_VIEW,
		label: 'motion view',
		shader: 'motion_view',
		layouts: [LAYOUT_EFFECT],
		multisampledLayouts: [LAYOUT_EFFECT_DEPTH_MS],
	},
];
