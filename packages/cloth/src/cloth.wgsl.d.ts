// The types of cloth.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly alpha: 'f32';
		readonly lastAlpha: 'f32';
		readonly flies: 'f32';
		readonly along: 'f32';
		readonly across: 'f32';
		readonly span: 'f32';
		readonly ripple: 'f32';
		readonly swing: 'f32';
		readonly rope: 'f32';
		readonly size: 'vec2f';
		readonly wrinkle: 'f32';
	},
	'cloth' | 'weave'
>;
export default shader;
