// The types of grass.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly windOrigin: 'vec2f';
		readonly windBox: 'f32';
		readonly windStrength: 'f32';
		readonly windLayer: 'f32';
		readonly sway: 'f32';
		readonly swayDistance: 'f32';
		readonly cull: 'f32';
		readonly stems: 'f32';
		readonly fold: 'f32';
		readonly keel: 'f32';
		readonly translucency: 'f32';
		readonly drawDistance: 'f32';
		readonly shadowDistance: 'f32';
	},
	'wind' | 'airSettings'
>;
export default shader;
