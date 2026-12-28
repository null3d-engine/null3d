// The types of cards-flat.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly cells: 'vec4f';
		readonly picture: 'vec4f';
		readonly offset: 'vec4f';
		readonly leafMask: 'vec4f';
	},
	'impostorColor' | 'impostorSurface'
>;
export default shader;
