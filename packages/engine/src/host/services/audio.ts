// The audio host service, web side. A2 exposes availability only; A3 extends this service with the
// decoder, mixer and worklet calls that the sound add-on uses.

import type { HostAudio } from '../types.ts';

/** Makes the web audio service, reporting whether the browser has Web Audio. */
export function createWebAudioService(): HostAudio {
	return {
		available(): boolean {
			return typeof (globalThis as { AudioContext?: unknown }).AudioContext === 'function';
		},
	};
}
