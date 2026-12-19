// The audio host service, native side: the host's own mixer, which the sound add-on drives.

import { nativeHostHooks } from '../native-hooks.ts';
import type { HostAudio, NativeAudioHooks } from '../types.ts';

export type { NativeAudioHooks };

/** Makes the native audio service, reporting whether the host has a sound mixer. */
export function createNativeAudioService(): HostAudio {
	return {
		available(): boolean {
			return nativeAudio() !== undefined;
		},
	};
}

/** The native host's sound mixer, or undefined on a host without one. */
export function nativeAudio(): NativeAudioHooks | undefined {
	return nativeHostHooks()?.audio;
}
