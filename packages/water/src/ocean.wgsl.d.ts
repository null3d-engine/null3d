// The types of ocean.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly tiles: 'vec3f';
		readonly foam: 'f32';
		readonly count: 'f32';
		readonly softness: 'f32';
		readonly stateLayer: 'f32';
		readonly surf: 'f32';
		readonly body: 'vec4f';
		readonly absorption: 'vec3f';
		readonly glow: 'f32';
		readonly stateBox: 'vec4f';
		readonly shoreOrigin: 'vec2f';
		readonly shoreSize: 'vec2f';
		readonly shoreShape: 'vec4f';
	},
	'bands' | 'mirror' | 'surfaceState' | 'shoreMap'
>;
export default shader;
