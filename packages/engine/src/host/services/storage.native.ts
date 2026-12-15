// The storage host service, native side. Storage and caches stay off until A5 decides a native
// cache; every accessor reports unavailable and cache() rejects explicitly.

import type { HostCacheLike, HostStorage } from '../types.ts';

/** Makes the native storage service, unavailable in A2. */
export function createNativeStorageService(): HostStorage {
	return {
		available(): boolean {
			return false;
		},
		subtle(): undefined {
			return undefined;
		},
		cache(): Promise<HostCacheLike> {
			return Promise.reject(new Error('null3D: storage is not available on the native host.'));
		},
		indexedDb(): undefined {
			return undefined;
		},
		webStorage(): undefined {
			return undefined;
		},
		fileHandles(): undefined {
			return undefined;
		},
		serviceWorker(): undefined {
			return undefined;
		},
	};
}

/** The page's localStorage; the native host has none. */
export function webStorage(): undefined {
	return undefined;
}

/** The page's localStorage; the native host has none. */
export function localStorage(): undefined {
	return undefined;
}

/** Subtle crypto; the native host has none in A2. */
export function cryptoDigest(): undefined {
	return undefined;
}

/** A random UUID; the native host has none in A2. */
export function randomUuid(): undefined {
	return undefined;
}

/** The native host's IndexedDB factory; it has none in A2. */
export function indexedDb(): undefined {
	return undefined;
}

/** The native host's storage estimate; it has none in A2. */
export function storageEstimate(): undefined {
	return undefined;
}
