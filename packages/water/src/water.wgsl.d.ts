// The types of water.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly ripple: 'f32';
		readonly waveAmplitude: 'f32';
		readonly softness: 'f32';
		readonly viewPath: 'f32';
		readonly caustics: 'vec3f';
		readonly foamOpacity: 'f32';
		readonly foamOrigin: 'vec2f';
		readonly foamSize: 'vec2f';
		readonly foamSolid: 'f32';
		readonly bedFromShape: 'f32';
		readonly junctionOrigin: 'vec2f';
		readonly junctionSize: 'vec2f';
		readonly windOrigin: 'vec2f';
		readonly windBox: 'f32';
		readonly windLayer: 'f32';
		readonly windRipple: 'f32';
		readonly rain: 'f32';
		readonly absorption: 'vec3f';
		readonly stateBox: 'vec4f';
		readonly stateLayer: 'f32';
	},
	'mirror' | 'foamMap' | 'junctionMap' | 'wind' | 'airSettings' | 'surfaceState'
>;
export default shader;
