// The storage host service, native side. The native host keeps the engine's local and session notes
// through its storage hooks, and offers no caches, crypto or file handles.

import { nativeHostHooks } from '../native-hooks';
import type { HostCacheLike, HostStorage, HostWebStorageLike } from '../types.ts';

type StorageKind = 'local' | 'session';

function nativeWebStorage(kind: StorageKind): HostWebStorageLike | undefined {
	const hooks = nativeHostHooks();
	if (
		hooks === undefined ||
		typeof hooks.storageGetItem !== 'function' ||
		typeof hooks.storageSetItem !== 'function' ||
		typeof hooks.storageRemoveItem !== 'function' ||
		typeof hooks.storageClear !== 'function' ||
		typeof hooks.storageKeys !== 'function'
	)
		return undefined;
	const keys = () => hooks.storageKeys?.(kind) ?? [];
	return {
		get length(): number {
			return keys().length;
		},
		getItem(key: string): string | null {
			return hooks.storageGetItem?.(kind, String(key)) ?? null;
		},
		setItem(key: string, value: string): void {
			hooks.storageSetItem?.(kind, String(key), String(value));
		},
		removeItem(key: string): void {
			hooks.storageRemoveItem?.(kind, String(key));
		},
		clear(): void {
			hooks.storageClear?.(kind);
		},
		key(index: number): string | null {
			const list = keys();
			return Number.isInteger(index) && index >= 0 && index < list.length
				? (list[index] ?? null)
				: null;
		},
	};
}

/** Makes the native storage service. */
export function createNativeStorageService(): HostStorage {
	return {
		available(): boolean {
			return nativeWebStorage('local') !== undefined;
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
		webStorage(kind: 'local' | 'session'): HostWebStorageLike | undefined {
			return nativeWebStorage(kind);
		},
		fileHandles(): undefined {
			return undefined;
		},
		serviceWorker(): undefined {
			return undefined;
		},
	};
}

/** The page's localStorage, kept by the native host when it names a folder. */
export function webStorage(kind: StorageKind): HostWebStorageLike | undefined {
	return nativeWebStorage(kind);
}

/** The page's localStorage, kept by the native host when it names a folder. */
export function localStorage(): HostWebStorageLike | undefined {
	return nativeWebStorage('local');
}

/** The page's sessionStorage, kept in the native host's process memory. */
export function sessionStorage(): HostWebStorageLike | undefined {
	return nativeWebStorage('session');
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

/** The origin private file system and storage estimate; unavailable on the native host. */
export interface HostStorageManagerLike {
	getDirectory(): Promise<never>;
	estimate(): Promise<{ quota?: number; usage?: number }>;
}

/** The native host's storage manager; it has none in A2. */
export function storageManager(): undefined {
	return undefined;
}

/** The native host's Cache Storage; it has none in A2. */
export function cachesStore(): undefined {
	return undefined;
}

/** The native host has no file system sync handles in A2. */
export function fileSystemFileHandleSyncAvailable(): boolean {
	return false;
}
