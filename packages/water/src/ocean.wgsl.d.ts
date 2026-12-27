// The types of ocean.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly tiles: 'vec3f';
		readonly foam: 'f32';
		readonly count: 'f32';
		readonly softness: 'f32';
		readonly body: 'vec4f';
		readonly absorption: 'vec3f';
		readonly stateBox: 'vec4f';
		readonly stateLayer: 'f32';
	},
	'bands' | 'mirror' | 'surfaceState'
>;
export default shader;
