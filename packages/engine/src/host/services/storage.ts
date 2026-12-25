// The storage host service, web side. Each accessor reads the browser's global storage API at call
// time and returns undefined where this context does not provide it.

import type { HostCacheLike, HostStorage, HostWebStorageLike } from '../types.ts';

export function webStorage(kind: 'local' | 'session'): HostWebStorageLike | undefined {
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
		async cache(name: string): Promise<HostCacheLike> {
			const caches = (globalThis as { caches?: { open?: (name: string) => Promise<unknown> } })
				.caches;
			if (typeof caches?.open !== 'function')
				throw new Error('null3D: the Cache API is not available in this context.');
			return (await caches.open(String(name))) as HostCacheLike;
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

/** The page's localStorage, or undefined where the browser refuses it. */
export function localStorage(): unknown | undefined {
	try {
		return (globalThis as { localStorage?: unknown }).localStorage ?? undefined;
	} catch {
		return undefined;
	}
}

/** The tab's sessionStorage, or undefined where the browser refuses it. */
export function sessionStorage(): unknown | undefined {
	try {
		return (globalThis as { sessionStorage?: unknown }).sessionStorage ?? undefined;
	} catch {
		return undefined;
	}
}

/** SHA-256 of bytes through the browser's subtle crypto, when the page offers it. */
export function cryptoDigest(): ((data: BufferSource) => Promise<ArrayBuffer>) | undefined {
	const subtle = (
		globalThis as {
			crypto?: {
				subtle?: { digest(algorithm: string, data: BufferSource): Promise<ArrayBuffer> };
			};
		}
	).crypto?.subtle;
	return typeof subtle?.digest === 'function'
		? (data) => subtle.digest('SHA-256', data)
		: undefined;
}

/** A random UUID from the browser, when it offers one. */
export function randomUuid(): string | undefined {
	return (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
}

/** The browser's IndexedDB factory, when the context provides one. */
export function indexedDb(): unknown | undefined {
	return (globalThis as { indexedDB?: unknown }).indexedDB;
}

/** The browser's storage estimate for this origin, when it offers one. */
export function storageEstimate(): Promise<{ quota?: number; usage?: number }> | undefined {
	const storage = (
		globalThis as {
			navigator?: {
				storage?: { estimate?: () => Promise<{ quota?: number; usage?: number }> };
			};
		}
	).navigator?.storage;
	if (typeof storage?.estimate !== 'function') return undefined;
	return storage.estimate.call(storage);
}

/** The origin private file system and storage estimate that the browser's storage manager gives. */
export interface HostStorageManagerLike {
	getDirectory(): Promise<FileSystemDirectoryHandle>;
	estimate(): Promise<{ quota?: number; usage?: number }>;
}

/**
 * The browser's storage manager, when it gives both the origin private file system and storage
 * estimate. A manager that lacks either function returns undefined.
 */
export function storageManager(): HostStorageManagerLike | undefined {
	const storage = (
		globalThis as {
			navigator?: {
				storage?: {
					getDirectory?: () => Promise<FileSystemDirectoryHandle>;
					estimate?: () => Promise<{ quota?: number; usage?: number }>;
				};
			};
		}
	).navigator?.storage;
	if (typeof storage?.getDirectory !== 'function' || typeof storage.estimate !== 'function')
		return undefined;
	const getDirectory = storage.getDirectory;
	const estimate = storage.estimate;
	return {
		getDirectory: () => getDirectory.call(storage),
		estimate: () => estimate.call(storage),
	};
}

/** The browser's Cache Storage, when the context provides it. */
export function cachesStore(): CacheStorage | undefined {
	return (globalThis as { caches?: CacheStorage }).caches;
}

/** True when files have sync access handles: in a dedicated worker. */
export function fileSystemFileHandleSyncAvailable(): boolean {
	const file = (globalThis as { FileSystemFileHandle?: { readonly prototype: object } })
		.FileSystemFileHandle;
	return !!file && 'createSyncAccessHandle' in file.prototype;
}
