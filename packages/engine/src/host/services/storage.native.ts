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
