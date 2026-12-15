import { afterEach, describe, expect, test } from 'bun:test';
import {
	cryptoDigest as nativeCryptoDigest,
	indexedDb as nativeIndexedDb,
	localStorage as nativeLocalStorage,
	randomUuid as nativeRandomUuid,
	storageEstimate as nativeStorageEstimate,
	webStorage as nativeWebStorage,
} from './storage.native.ts';
import {
	cryptoDigest,
	indexedDb,
	localStorage,
	randomUuid,
	storageEstimate,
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
		expect(webStorage('local')).toBe(store);
		expect(webStorage('session')).toBe(session);
		expect(indexedDb()).toEqual({ name: 'db' });
		expect(randomUuid()).toBe('uuid-1');
		expect(await storageEstimate()).toEqual({ quota: 99, usage: 1 });
		const digest = cryptoDigest();
		const bytes = new Uint8Array([1, 2]).buffer;
		expect(await digest?.(bytes)).toBe(bytes);
	});

	test('returns undefined where the native host has no storage or crypto', async () => {
		expect(nativeLocalStorage()).toBeUndefined();
		expect(nativeWebStorage()).toBeUndefined();
		expect(nativeIndexedDb()).toBeUndefined();
		expect(nativeRandomUuid()).toBeUndefined();
		expect(nativeStorageEstimate()).toBeUndefined();
		expect(nativeCryptoDigest()).toBeUndefined();
	});
});
