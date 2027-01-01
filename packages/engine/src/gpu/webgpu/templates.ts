// The rows of the render pipeline templates that WebGPU alone draws. `gpu/templates.ts` holds the rows
// that both GPU paths read.
import {
	LAYOUT_AO_DEPTH_MS,
	LAYOUT_DOF_COMPOSITE_MS,
	LAYOUT_EFFECT_DEPTH_MS,
	LAYOUT_PARTICLE_DEPTH_MS,
	LAYOUT_SUBSURFACE_COMPOSITE_MS,
	LAYOUT_SUN_REACH,
	LAYOUT_TAA,
	LAYOUT_TAA_MS,
	LAYOUT_VIEW_COPY,
	TEMPLATE_AO_DEPTH_MS,
	TEMPLATE_DOF_COMPOSITE_MS,
	TEMPLATE_DOF_SETUP_MS,
	TEMPLATE_FOG_APPLY_MS,
	TEMPLATE_MOTION_BLUR_SETUP_MS,
	TEMPLATE_PARTICLE_DEPTH_MS,
	TEMPLATE_SUBSURFACE_COMPOSITE_MS,
	TEMPLATE_SUN_REACH,
	TEMPLATE_TAA_RESOLVE_MS,
	TEMPLATE_UPSCALE_CONVERT,
	TEMPLATE_UPSCALE_TEMPORAL,
	TEMPLATE_VIEW_COPY,
} from '../../generated/gpu';
import type { EngineTemplate } from '../templates';

/**
 * The templates that only WebGPU draws, whose shaders have no WebGL2 build. They stand apart in a
 * file of their own, so that a page on WebGL2 does not download them.
 */
export const WEBGPU_TEMPLATES: readonly EngineTemplate[] = [
	{
		template: TEMPLATE_PARTICLE_DEPTH_MS,
		label: 'particle depth ms',
		shader: 'particle_depth_ms',
		layouts: [LAYOUT_PARTICLE_DEPTH_MS],
	},
	{
		template: TEMPLATE_AO_DEPTH_MS,
		label: 'ao depth ms',
		shader: 'ao_ms',
		pipeline: 'depth',
		layouts: [LAYOUT_AO_DEPTH_MS],
	},
	{
		template: TEMPLATE_DOF_SETUP_MS,
		label: 'dof setup ms',
		shader: 'dof_ms',
		pipeline: 'setup',
		layouts: [LAYOUT_EFFECT_DEPTH_MS],
	},
	{
		template: TEMPLATE_DOF_COMPOSITE_MS,
		label: 'dof composite ms',
		shader: 'dof_ms',
		pipeline: 'composite',
		layouts: [LAYOUT_DOF_COMPOSITE_MS],
	},
	{
		template: TEMPLATE_MOTION_BLUR_SETUP_MS,
		label: 'motion blur setup ms',
		shader: 'motion_blur_ms',
		pipeline: 'setup',
		layouts: [LAYOUT_EFFECT_DEPTH_MS],
	},
	{
		template: TEMPLATE_SUBSURFACE_COMPOSITE_MS,
		label: 'subsurface down ms',
		shader: 'subsurface_blur_ms',
		pipeline: 'down',
		layouts: [LAYOUT_SUBSURFACE_COMPOSITE_MS],
	},
	{
		template: TEMPLATE_FOG_APPLY_MS,
		label: 'fog apply ms',
		shader: 'fog_volume_ms',
		pipeline: 'apply',
		layouts: [LAYOUT_DOF_COMPOSITE_MS],
	},
	// The copy of a view's image into its target. WebGL2 draws such a view into its target itself.
	{
		template: TEMPLATE_VIEW_COPY,
		label: 'view copy',
		shader: 'view_copy',
		layouts: [LAYOUT_VIEW_COPY],
	},
	{
		template: TEMPLATE_TAA_RESOLVE_MS,
		label: 'taa resolve ms',
		shader: 'taa_ms',
		pipeline: 'resolve',
		layouts: [LAYOUT_TAA_MS],
	},
	{
		template: TEMPLATE_UPSCALE_CONVERT,
		label: 'upscale convert',
		shader: 'upscale',
		pipeline: 'convert',
		layouts: [LAYOUT_TAA],
	},
	{
		template: TEMPLATE_UPSCALE_TEMPORAL,
		label: 'upscale',
		shader: 'upscale',
		pipeline: 'upscale',
		layouts: [LAYOUT_TAA],
	},
	// The highest casters of the sun's shadow map, which the soft edges read before their search. On
	// WebGL2 the search reads every place.
	{
		template: TEMPLATE_SUN_REACH,
		label: 'sun reach',
		shader: 'sun_reach',
		layouts: [LAYOUT_SUN_REACH],
	},
];
