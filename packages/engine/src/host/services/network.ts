// The network host service, web side. Requests go to the browser's fetch at call time.

import type {
	HostAbortControllerLike,
	HostNetwork,
	HostRequestInit,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
} from '../types.ts';

/** The options that a network request takes. */
export type NetworkRequestInit = HostRequestInit;

/** A network response, on the web a browser Response and on the native side the TS helper. */
export type NetworkResponse = HostResponseLike;

/** An abort controller for a network request. */
export type NetworkAbortController = HostAbortControllerLike;

/** True when this context can make a network request. */
export function available(): boolean {
	return typeof (globalThis as { fetch?: unknown }).fetch === 'function';
}

/** Makes a request for an address that the page or sketch names. */
export async function fetch(
	input: string | URL,
	init?: HostRequestInit,
): Promise<HostResponseLike> {
	const browserFetch = (
		globalThis as { fetch?: (input: string | URL, init?: RequestInit) => Promise<unknown> }
	).fetch;
	if (typeof browserFetch !== 'function')
		throw new Error('null3D: fetch is not available in this context.');
	const response =
		init === undefined
			? await browserFetch.call(globalThis, input)
			: await browserFetch.call(globalThis, input, init as RequestInit);
	return response as HostResponseLike;
}

/** Makes a response with `body` and `init`. */
export function createResponse(body?: HostResponseBody, init?: HostResponseInit): HostResponseLike {
	return new globalThis.Response(
		body as unknown as string,
		init as unknown as ResponseInit,
	) as unknown as HostResponseLike;
}

/** Makes an abort controller. */
export function createAbortController(): HostAbortControllerLike {
	return new globalThis.AbortController() as unknown as HostAbortControllerLike;
}

/** Makes the web network service. */
export function createWebNetworkService(): HostNetwork {
	return { available, fetch };
}
