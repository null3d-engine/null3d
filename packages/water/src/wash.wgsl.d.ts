// The types of wash.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly shoreBox: 'vec4f';
		readonly shoreShape: 'vec4f';
		readonly wash: 'vec4f';
		readonly film: 'vec4f';
	},
	'shoreMap'
>;
export default shader;
