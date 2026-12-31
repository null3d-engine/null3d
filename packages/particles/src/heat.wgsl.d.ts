// The types of heat.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledEffect } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledEffect<
	{
		readonly air_a: 'vec4f';
		readonly air_b: 'vec4f';
		readonly air_c: 'vec4f';
		readonly half_a: 'vec3f';
		readonly start: 'f32';
		readonly half_b: 'vec3f';
		readonly ripples: 'f32';
		readonly half_c: 'vec3f';
		readonly turn: 'vec4f';
		readonly lens: 'vec3f';
	},
	never
>;
export default shader;
