import { afterEach, describe, expect, test } from 'bun:test';
import {
	createNativeStorageService,
	cachesStore as nativeCachesStore,
	cryptoDigest as nativeCryptoDigest,
	fileSystemFileHandleSyncAvailable as nativeFileSystemFileHandleSyncAvailable,
	indexedDb as nativeIndexedDb,
	localStorage as nativeLocalStorage,
	randomUuid as nativeRandomUuid,
	sessionStorage as nativeSessionStorage,
	storageEstimate as nativeStorageEstimate,
	storageManager as nativeStorageManager,
	webStorage as nativeWebStorage,
} from './storage.native.ts';
import {
	cachesStore,
	cryptoDigest,
	fileSystemFileHandleSyncAvailable,
	indexedDb,
	localStorage,
	randomUuid,
	sessionStorage,
	storageEstimate,
	storageManager,
	webStorage,
} from './storage.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const SAVED: { key: string; descriptor: PropertyDescriptor | undefined }[] = [];

function stub(key: string, value: unknown): void {
	SAVED.push({ key, descriptor: Object.getOwnPropertyDescriptor(GLOBALS, key) });
	Object.defineProperty(GLOBALS, key, { value, writable: true, configurable: true });
}

afterEach(() => {
	for (const { key, descriptor } of SAVED.splice(0).reverse()) {
		if (descriptor === undefined) Reflect.deleteProperty(GLOBALS, key);
		else Object.defineProperty(GLOBALS, key, descriptor);
	}
});

describe('the storage host service helpers', () => {
	test('reach browser storage, crypto and IndexedDB on the web side', async () => {
		const store = {
			length: 0,
			setItem() {},
			removeItem() {},
			clear() {},
			key: () => null,
			getItem: () => null,
		};
		stub('localStorage', store);
		const session = {
			length: 0,
			setItem() {},
			removeItem() {},
			clear() {},
			key: () => null,
			getItem: () => null,
		};
		stub('sessionStorage', session);
		stub('indexedDB', { name: 'db' });
		stub('navigator', { storage: { estimate: async () => ({ quota: 99, usage: 1 }) } });
		stub('crypto', {
			randomUUID: () => 'uuid-1',
			subtle: { digest: async (_algorithm: string, data: ArrayBuffer) => data },
		});
		expect(localStorage()).toBe(store);
		expect(sessionStorage()).toBe(session);
		expect(webStorage('local')).toBe(store);
		expect(webStorage('session')).toBe(session);
		expect(indexedDb()).toEqual({ name: 'db' });
		expect(randomUuid()).toBe('uuid-1');
		expect(await storageEstimate()).toEqual({ quota: 99, usage: 1 });
		const root = { kind: 'directory' } as unknown as FileSystemDirectoryHandle;
		const directory = () => Promise.resolve(root);
		const estimate = async () => ({ quota: 20, usage: 5 });
		stub('navigator', { storage: { getDirectory: directory, estimate } });
		const manager = storageManager();
		expect(manager).toBeDefined();
		expect(await manager?.getDirectory()).toBe(root);
		expect(await manager?.estimate()).toEqual({ quota: 20, usage: 5 });
		stub('navigator', { storage: { getDirectory: directory } });
		expect(storageManager()).toBeUndefined();
		stub('navigator', { storage: { estimate } });
		expect(storageManager()).toBeUndefined();
		const cacheStore = { name: 'caches' } as unknown as CacheStorage;
		stub('caches', cacheStore);
		expect(cachesStore()).toBe(cacheStore);
		class WithSync {
			createSyncAccessHandle() {}
		}
		stub('FileSystemFileHandle', { prototype: WithSync.prototype });
		expect(fileSystemFileHandleSyncAvailable()).toBe(true);
		stub('FileSystemFileHandle', { prototype: {} });
		expect(fileSystemFileHandleSyncAvailable()).toBe(false);
		const digest = cryptoDigest();
		const bytes = new Uint8Array([1, 2]).buffer;
		expect(await digest?.(bytes)).toBe(bytes);
	});

	test('returns undefined where the native host has no storage or crypto', async () => {
		expect(nativeLocalStorage()).toBeUndefined();
		expect(nativeSessionStorage()).toBeUndefined();
		expect(nativeWebStorage('local')).toBeUndefined();
		expect(nativeWebStorage('session')).toBeUndefined();
		expect(nativeIndexedDb()).toBeUndefined();
		expect(nativeRandomUuid()).toBeUndefined();
		expect(nativeStorageEstimate()).toBeUndefined();
		expect(nativeStorageManager()).toBeUndefined();
		expect(nativeCachesStore()).toBeUndefined();
		expect(nativeFileSystemFileHandleSyncAvailable()).toBe(false);
		expect(nativeCryptoDigest()).toBeUndefined();
		expect(createNativeStorageService().available()).toBe(false);
	});

	test('reads and writes the native host storage through its hooks', async () => {
		const items = new Map<string, string>();
		const prefix = (kind: string) => `${kind}:`;
		const hooks = {
			storageGetItem: (kind: string, key: string) => items.get(prefix(kind) + key) ?? null,
			storageSetItem: (kind: string, key: string, value: string) => {
				items.set(prefix(kind) + key, value);
			},
			storageRemoveItem: (kind: string, key: string) => {
				items.delete(prefix(kind) + key);
			},
			storageClear: (kind: string) => {
				for (const key of [...items.keys()]) if (key.startsWith(prefix(kind))) items.delete(key);
			},
			storageKeys: (kind: string) =>
				[...items.keys()]
					.filter((key) => key.startsWith(prefix(kind)))
					.map((key) => key.slice(prefix(kind).length))
					.sort(),
		};
		stub('__null3dHost', hooks);
		const local = nativeLocalStorage();
		const session = nativeSessionStorage();
		expect(local).toBeDefined();
		expect(session).toBeDefined();
		local?.setItem('null3d.calibration:game', '{"ended":true}');
		session?.setItem('null3d.play:game', '{"preset":"high"}');
		expect(local?.getItem('null3d.calibration:game')).toBe('{"ended":true}');
		expect(local?.length).toBe(1);
		expect(local?.key(0)).toBe('null3d.calibration:game');
		expect(local?.key(1)).toBeNull();
		expect(session?.getItem('null3d.play:game')).toBe('{"preset":"high"}');
		expect(local?.getItem('null3d.play:game')).toBeNull();
		local?.removeItem('null3d.calibration:game');
		expect(local?.getItem('null3d.calibration:game')).toBeNull();
		session?.clear();
		expect(session?.length).toBe(0);
		const service = createNativeStorageService();
		expect(service.available()).toBe(true);
		expect(service.webStorage('local')?.getItem('missing')).toBeNull();
		expect(service.webStorage('session')?.getItem('missing')).toBeNull();
		await expect(service.cache('v1')).rejects.toThrow(/not available/);
	});
});
