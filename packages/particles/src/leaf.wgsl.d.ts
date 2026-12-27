// The types of leaf.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly joint: 'f32';
		readonly veins: 'f32';
		readonly lobes: 'vec4f';
		readonly halfway: 'f32';
		readonly under: 'vec3f';
		readonly painted: 'f32';
		readonly trembles: 'vec4f';
	},
	never
>;
export default shader;
