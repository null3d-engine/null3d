// The types of grounded.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly groundArea: 'vec4f';
		readonly groundGrid: 'vec3f';
		readonly climb: 'f32';
		readonly tiles: 'vec4f';
		readonly layerRoughness: 'vec4f';
		readonly layerNormals: 'vec4f';
		readonly softness: 'f32';
		readonly normalScale: 'f32';
		readonly repeats: 'f32';
		readonly maps: 'f32';
	},
	'groundHeights' | 'groundTints' | 'groundColors' | 'groundSurfaces' | 'ownColor' | 'ownNormal'
>;
export default shader;
