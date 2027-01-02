// The types of water-lowest.wgsl, which the null3D Vite plugin writes when it compiles the file.
// Edit the WGSL, not this file.
import type { CompiledMaterial } from '@null3d/vite-plugin/shader-types';

declare const shader: CompiledMaterial<
	{
		readonly stateBox: 'vec4f';
		readonly caustics: 'vec3f';
		readonly flags: 'f32';
		readonly absorption: 'vec3f';
		readonly ripple: 'f32';
		readonly waveAmplitude: 'f32';
		readonly softBox: 'f32';
		readonly viewFoam: 'f32';
		readonly windRain: 'f32';
		readonly foamOrigin: 'vec2f';
		readonly foamSize: 'vec2f';
		readonly junctionOrigin: 'vec2f';
		readonly junctionSize: 'vec2f';
		readonly windOrigin: 'vec2f';
	},
	'mirror' | 'foamMap' | 'junctionMap' | 'wind' | 'airSettings' | 'surfaceState'
>;
export default shader;
