// The streams host service, native side. A2 has no native stream implementation; the optional
// factories return undefined and availability is false.

import type { HostStreams } from '../types.ts';

/** Makes the native streams service, which reports the feature unavailable in A2. */
export function createNativeStreamsService(): HostStreams {
	return {
		available(): boolean {
			return false;
		},
		decompression(): undefined {
			return undefined;
		},
		compression(): undefined {
			return undefined;
		},
		createWritableSink(): undefined {
			return undefined;
		},
	};
}
