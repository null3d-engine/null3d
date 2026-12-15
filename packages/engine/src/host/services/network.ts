// The network host service, web side. Requests go to the browser's fetch at call time.

import type { HostNetwork, HostRequestInit, HostResponseLike } from '../types.ts';

/** Makes the web network service. */
export function createWebNetworkService(): HostNetwork {
	return {
		available(): boolean {
			return typeof (globalThis as { fetch?: unknown }).fetch === 'function';
		},
		async fetch(input: string | URL, init?: HostRequestInit): Promise<HostResponseLike> {
			const browserFetch = (
				globalThis as { fetch?: (input: string, init?: RequestInit) => Promise<unknown> }
			).fetch;
			if (typeof browserFetch !== 'function')
				throw new Error('null3D: fetch is not available in this context.');
			const response =
				init === undefined
					? await browserFetch.call(globalThis, String(input))
					: await browserFetch.call(globalThis, String(input), init as RequestInit);
			return response as HostResponseLike;
		},
	};
}
