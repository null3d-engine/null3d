// The types of feed.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly resolution: 'vec2f';
		readonly glow: 'f32';
		readonly power: 'f32';
		readonly subpixels: 'f32';
		readonly scan: 'f32';
		readonly dead: 'f32';
		readonly gain: 'f32';
	},
	'screen' | 'feed'
>;
export default shader;
