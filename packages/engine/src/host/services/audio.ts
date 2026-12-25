// The audio host service, web side. The sound add-on's page half makes the browser's audio itself,
// so this side tells whether the browser has Web Audio, and gives no native mixer.

import type { HostAudio, NativeAudioHooks } from '../types.ts';

export type { NativeAudioHooks };

/** Makes the web audio service, reporting whether the browser has Web Audio. */
export function createWebAudioService(): HostAudio {
	return {
		available(): boolean {
			return typeof (globalThis as { AudioContext?: unknown }).AudioContext === 'function';
		},
	};
}

/** The native host's sound mixer, which a browser does not have. */
export function nativeAudio(): NativeAudioHooks | undefined {
	return undefined;
}
