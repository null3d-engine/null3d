// The audio host service, native side. The native mixer lands in A3; A2 reports the service
// unavailable.

import type { HostAudio } from '../types.ts';

/** Makes the native audio service, unavailable until A3. */
export function createNativeAudioService(): HostAudio {
	return {
		available(): boolean {
			return false;
		},
	};
}
