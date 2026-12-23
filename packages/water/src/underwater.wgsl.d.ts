// The types of underwater.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledEffect } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledEffect<
	{
		readonly tint: 'vec3f';
		readonly density: 'f32';
		readonly caustics: 'vec3f';
		readonly level: 'f32';
		readonly waveAmplitude: 'f32';
		readonly red: 'f32';
		readonly shift: 'vec2f';
		readonly eye: 'vec3f';
		readonly green: 'f32';
		readonly current: 'vec2f';
		readonly lens: 'f32';
		readonly blue: 'f32';
		readonly up: 'vec3f';
		readonly near: 'f32';
		readonly back: 'vec3f';
		readonly mirror: 'f32';
		readonly right: 'vec3f';
	},
	never
>;
export default shader;
