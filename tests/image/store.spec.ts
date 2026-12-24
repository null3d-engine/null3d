import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface StorePage {
	get(name: string): Promise<string | Uint8Array | undefined>;
	set(name: string, value: unknown): Promise<void>;
}

interface IdbRequest<T> {
	result: T;
	error: unknown;
	onsuccess: ((event: unknown) => void) | null;
}

interface IdbObjectStore {
	get(key?: unknown): IdbRequest<unknown>;
	put(value: unknown, key?: unknown): IdbRequest<unknown>;
}

interface IdbTransaction {
	objectStore(name: string): IdbObjectStore;
	oncomplete: ((event: unknown) => void) | null;
}

interface IdbDatabase {
	transaction(names: string, mode: string): IdbTransaction;
	close(): void;
}

interface IdbOpenRequest extends IdbRequest<IdbDatabase> {
	onsuccess: ((event: unknown) => void) | null;
}

interface IdbFactory {
	open(this: unknown, name: string, version?: number): IdbOpenRequest;
}

declare const window: { openStore(name: string): Promise<StorePage> };
declare const indexedDB: {
	open(name: string, version?: number): IdbOpenRequest;
	deleteDatabase(name: string): { onsuccess: ((event: unknown) => void) | null };
};
declare const IDBObjectStore: { prototype: IdbObjectStore };
declare const IDBFactory: { prototype: IdbFactory };

/** Opens the page without its cases, in which a test makes its own calls. */
async function idle(page: Page): Promise<void> {
	await page.goto('store.html?idle');
	await pageResult(page, 30_000);
}

const read = (page: Page, name: string) =>
	page.evaluate(
		async (name) =>
			window.openStore('kept').then(
				(store) => store.get(name).then(String, (error) => error.code as string),
				(error) => error.code as string,
			),
		name,
	);

test('a store keeps names, limits and order, on the page and in a worker', async ({ page }) => {
	await page.goto('store.html');
	const result = await pageResult<{ error?: string; page: string[]; worker: string[] }>(
		page,
		60_000,
	);
	expect(result.error).toBeUndefined();
	expect(result.page).toHaveLength(7);
	expect(result.worker).toEqual(result.page);
});

test('a saved value outlives its page, and two tabs share it', async ({ page, context }) => {
	await idle(page);
	await page.evaluate(async () => (await window.openStore('kept')).set('level', '7'));
	const second = await context.newPage();
	await idle(second);
	expect(await read(second, 'level')).toBe('7');
	await second.evaluate(async () => (await window.openStore('kept')).set('level', '8'));
	expect(await read(page, 'level')).toBe('8');
	await page.close();
	await second.reload();
	expect(await read(second, 'level')).toBe('8');
});

test('two tabs cannot pass the total limit together', async ({ page, context }) => {
	const second = await context.newPage();
	await Promise.all([idle(page), idle(second)]);
	const fill = (tab: Page, names: string[]) =>
		tab.evaluate(async (names) => {
			const store = await window.openStore('kept');
			const saves = names.map((name) => store.set(name, new Uint8Array(4 * 2 ** 20)));
			return (await Promise.allSettled(saves)).filter((save) => save.status === 'fulfilled').length;
		}, names);
	const saved = await Promise.all([
		fill(page, ['a1', 'a2', 'a3', 'a4']),
		fill(second, ['b1', 'b2', 'b3', 'b4']),
	]);
	expect(saved[0] + saved[1]).toBe(5);
});

test('a failed read is an error and never an empty store', async ({ page }) => {
	await idle(page);
	await page.evaluate(async () => {
		await (await window.openStore('kept')).set('level', '7');
		// Damages the value behind the store's back.
		const db = await new Promise<IdbDatabase>((resolve) => {
			const request = indexedDB.open('null3d-store');
			request.onsuccess = () => resolve(request.result);
		});
		const transaction = db.transaction('values', 'readwrite');
		transaction.objectStore('values').put({ other: 'shape' }, ['kept', 'damaged']);
		await new Promise((resolve) => {
			transaction.oncomplete = resolve;
		});
		db.close();
	});
	expect(await read(page, 'damaged')).toBe('E1603');
	expect(await read(page, 'never')).toBe('undefined');
	// The browser refuses the read itself.
	await page.evaluate(() => {
		const refuse = () => {
			throw new DOMException('refused by the test', 'UnknownError');
		};
		Object.assign(IDBObjectStore.prototype, { kept: IDBObjectStore.prototype.get, get: refuse });
	});
	expect(await read(page, 'level')).toBe('E1602');
	await page.evaluate(() => {
		const { kept } = IDBObjectStore.prototype as unknown as { kept: IdbObjectStore['get'] };
		IDBObjectStore.prototype.get = kept;
	});
	expect(await read(page, 'level')).toBe('7');
});

test('a browser that refuses its storage fails the call, and a later call works', async ({
	page,
}) => {
	await page.addInitScript(() => {
		const open = IDBFactory.prototype.open;
		let refusals = 1;
		IDBFactory.prototype.open = function (...args) {
			if (refusals-- > 0) throw new DOMException('refused by the test', 'SecurityError');
			return open.apply(this, args);
		};
	});
	await idle(page);
	expect(await read(page, 'level')).toBe('E1602');
	expect(await read(page, 'level')).toBe('undefined');
});

test('a full disk keeps the value before', async ({ page }) => {
	await idle(page);
	const codes = await page.evaluate(async () => {
		const store = await window.openStore('kept');
		await store.set('level', '7');
		const { put } = IDBObjectStore.prototype;
		IDBObjectStore.prototype.put = () => {
			throw new DOMException('no room', 'QuotaExceededError');
		};
		const code = await store.set('level', '8').then(
			() => 'saved',
			(error) => error.code as string,
		);
		IDBObjectStore.prototype.put = put;
		return [code, await store.get('level')];
	});
	expect(codes).toEqual(['E1605', '7']);
});

test('a connection that the browser closes opens again', async ({ page }) => {
	await idle(page);
	await page.evaluate(async () => {
		await (await window.openStore('kept')).set('level', '7');
		// Another page's request to delete the database closes this page's connection.
		await new Promise((resolve) => {
			indexedDB.deleteDatabase('null3d-store').onsuccess = resolve;
		});
	});
	expect(await read(page, 'level')).toBe('undefined');
	await page.evaluate(async () => (await window.openStore('kept')).set('level', '9'));
	expect(await read(page, 'level')).toBe('9');
});
