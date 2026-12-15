// The storage host service, web side. Each accessor reads the browser's global storage API at call
// time and returns undefined where this context does not provide it.

import type { HostCacheLike, HostStorage, HostWebStorageLike } from '../types.ts';

function webStorage(kind: 'local' | 'session'): HostWebStorageLike | undefined {
	const storage = (
		globalThis as { localStorage?: HostWebStorageLike; sessionStorage?: HostWebStorageLike }
	)[kind === 'local' ? 'localStorage' : 'sessionStorage'];
	return storage === undefined || storage === null ? undefined : storage;
}

/** Makes the web storage service. */
export function createWebStorageService(): HostStorage {
	return {
		available(): boolean {
			const globals = globalThis as Record<string, unknown>;
			return (
				(typeof globals.crypto === 'object' && globals.crypto !== null) ||
				typeof globals.indexedDB === 'object' ||
				typeof globals.caches === 'object' ||
				webStorage('local') !== undefined ||
				webStorage('session') !== undefined
			);
		},
		subtle(): unknown | undefined {
			return (globalThis as { crypto?: { subtle?: unknown } }).crypto?.subtle;
		},
		cache(name: string): Promise<HostCacheLike> {
			const caches = (globalThis as { caches?: { open?: (name: string) => Promise<unknown> } })
				.caches;
			if (typeof caches?.open !== 'function')
				return Promise.reject(new Error('null3D: the Cache API is not available in this context.'));
			return caches.open(String(name)) as Promise<HostCacheLike>;
		},
		indexedDb(): unknown | undefined {
			return (globalThis as { indexedDB?: unknown }).indexedDB;
		},
		webStorage,
		fileHandles(): unknown | undefined {
			const globals = globalThis as {
				showOpenFilePicker?: unknown;
				showSaveFilePicker?: unknown;
				showDirectoryPicker?: unknown;
			};
			if (
				typeof globals.showOpenFilePicker !== 'function' &&
				typeof globals.showSaveFilePicker !== 'function' &&
				typeof globals.showDirectoryPicker !== 'function'
			)
				return undefined;
			return globals;
		},
		serviceWorker(): unknown {
			return (globalThis as { navigator?: { serviceWorker?: unknown } }).navigator?.serviceWorker;
		},
	};
}
