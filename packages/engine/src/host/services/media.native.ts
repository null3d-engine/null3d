// The media host service, native side. Video textures arrive with the native video player in A3;
// A2 reports the service unavailable and refuses a video source explicitly.

import type { HostMedia, HostVideoSourceLike } from '../types.ts';

/** Makes the native media service, unavailable in A2. */
export function createNativeMediaService(): HostMedia {
	return {
		available(): boolean {
			return false;
		},
		createVideoSource(): HostVideoSourceLike {
			throw new Error('null3D: video textures are not supported on the native host yet.');
		},
	};
}
