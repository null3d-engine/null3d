// The types of terrain-maps.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly tiles: 'vec4f';
		readonly layerBlend: 'vec4f';
		readonly layerLook: 'vec4f';
		readonly ground: 'vec4f';
		readonly patchTint: 'vec4f';
		readonly selection: 'vec2f';
		readonly patchScale: 'vec2f';
		readonly water: 'vec2f';
	},
	'splatMap' | 'layerColors' | 'layerSurfaces' | 'groundMap' | 'patchNoise'
>;
export default shader;
