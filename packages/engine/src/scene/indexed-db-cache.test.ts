import { describe, expect, test } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import { entryName } from './derived-cache';
import { EntryCacheStore, type EntryDb, indexedDbCache, type MetaRecord } from './indexed-db-cache';

/** Does the database keep an answer, as a browser's database can refuse one. */
let refuses = false;

/** The entries of a database in memory, by id. */
const metaStore = new Map<string, MetaRecord>();
const fileStore = new Map<string, Uint8Array>();

/** The database's operations over two maps of this file. */
const memoryDb: EntryDb = {
	async read(id) {
		if (refuses) return undefined;
		const meta = metaStore.get(id);
		const file = fileStore.get(id);
		return meta && file ? { file, hour: meta.hour } : undefined;
	},
	async write(meta, file) {
		if (refuses) return;
		metaStore.set(meta.id, { ...meta });
		fileStore.set(meta.id, file.slice());
	},
	async touch(id, hour) {
		if (refuses) return;
		const meta = metaStore.get(id);
		if (meta) metaStore.set(id, { ...meta, hour });
	},
	async metasOf(name) {
		if (refuses) return [];
		return [...metaStore.values()]
			.filter((meta) => meta.name === name)
			.map((meta) => ({ ...meta }));
	},
	async metas() {
		if (refuses) return [];
		return [...metaStore.values()].map((meta) => ({ ...meta }));
	},
	async delete(ids) {
		if (refuses) return;
		for (const id of ids) {
			metaStore.delete(id);
			fileStore.delete(id);
		}
	},
	async clear() {
		if (refuses) return;
		metaStore.clear();
		fileStore.clear();
	},
	async quota() {
		return refuses ? undefined : 1e9;
	},
};

/** Clears the database before each test. */
function fresh(): EntryDb {
	metaStore.clear();
	fileStore.clear();
	refuses = false;
	return memoryDb;
}

const HOUR = 3_600_000;

/** `length` bytes that start with `seed`. */
function bytes(length: number, seed = 1): Uint8Array {
	const data = new Uint8Array(length);
	for (let k = 0; k < length; k++) data[k] = (seed * 31 + k * 7) & 0xff;
	return data;
}

/** Waits for the writes that a store started, which run after the call. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the IndexedDB store', () => {
	test('misses a new key, then gives back the bytes that were put', async () => {
		const store = new EntryCacheStore(fresh(), undefined, () => 0);
		const cache = store.namespace('plants', '3');
		expect(await cache.get('kit:1')).toBeUndefined();
		await cache.put('kit:1', bytes(40));
		expect([...((await cache.get('kit:1')) ?? [])]).toEqual([...bytes(40)]);
		expect(await cache.get('kit:2')).toBeUndefined();
	});

	test('starts a write only after the call that asks for it returns', async () => {
		const db = fresh();
		let writes = 0;
		const counted: EntryDb = {
			...db,
			async write(meta, file) {
				writes++;
				await db.write(meta, file);
			},
		};
		const cache = new EntryCacheStore(counted, undefined, () => 0).namespace('plants', '3');
		const written = cache.put('k', bytes(8));
		await Promise.resolve();
		expect(writes).toBe(0);
		await written;
		expect(writes).toBe(1);
	});

	test('keeps namespaces apart, and gives one namespace for one name and version', async () => {
		const store = new EntryCacheStore(fresh(), undefined, () => 0);
		const a = store.namespace('a', '1');
		await a.put('k', bytes(4, 1));
		await store.namespace('b', '1').put('k', bytes(4, 2));
		await settle();
		expect([...((await a.get('k')) ?? [])]).toEqual([...bytes(4, 1)]);
		expect([...((await store.namespace('b', '1').get('k')) ?? [])]).toEqual([...bytes(4, 2)]);
		expect(store.namespace('a', '1')).toBe(a);
	});

	test("deletes the entries of a name's other versions, and leaves other names", async () => {
		const db = fresh();
		const first = new EntryCacheStore(db, undefined, () => 0);
		await first.namespace('plants', '1').put('k', bytes(4));
		await first.namespace('terrain', '1').put('k', bytes(4));
		await settle();
		const next = new EntryCacheStore(db, undefined, () => 0).namespace('plants', '2');
		await settle();
		expect(await next.get('k')).toBeUndefined();
		expect([...metaStore.values()].map(({ name, version }) => `${name}/${version}`).sort()).toEqual(
			['terrain/1'],
		);
	});

	test('misses a damaged entry, and writes it over', async () => {
		const db = fresh();
		const cache = new EntryCacheStore(db, undefined, () => 0).namespace('a', '1');
		await cache.put('k', bytes(64));
		await settle();
		const id = entryName('a\n1\nk');
		const file = fileStore.get(id) as Uint8Array;
		(file[file.length - 3] as number) ^= 0xff;
		expect(await cache.get('k')).toBeUndefined();
		await cache.put('k', bytes(64));
		await settle();
		expect(await cache.get('k')).toBeDefined();
	});

	test('deletes the entries used longest ago past its budget', async () => {
		let now = 0;
		const db = fresh();
		const store = new EntryCacheStore(db, 200, () => now);
		const cache = store.namespace('a', '1');
		await cache.put('old', bytes(100, 1));
		now += HOUR;
		await cache.put('middle', bytes(100, 2));
		now += HOUR;
		await cache.put('new', bytes(100, 3));
		await settle();
		await store.trim();
		expect(await cache.get('old')).toBeUndefined();
		expect(await cache.get('middle')).toBeUndefined();
		expect(await cache.get('new')).toBeDefined();
	});

	test('never rejects a read or a write when the database refuses', async () => {
		const store = new EntryCacheStore(fresh(), undefined, () => 0);
		const cache = store.namespace('a', '1');
		refuses = true;
		await cache.put('k', bytes(4));
		expect(await cache.get('k')).toBeUndefined();
		await store.clear();
	});

	test('clears every entry, including the writes that were already asked for', async () => {
		const store = new EntryCacheStore(fresh(), undefined, () => 0);
		const cache = store.namespace('a', '1');
		const written = cache.put('k', bytes(4));
		await store.clear();
		await written;
		expect(metaStore.size).toBe(0);
		expect(fileStore.size).toBe(0);
	});

	test('refuses a maxBytes that is not a whole number of bytes above 0', () => {
		for (const maxBytes of [0, -1, 1.5, Number.NaN]) {
			expect(() => indexedDbCache({ maxBytes })).toThrow(EngineError);
		}
	});

	test('misses every entry where the page has no IndexedDB', async () => {
		const cache = indexedDbCache().namespace('a', '1');
		await cache.put('k', bytes(4));
		expect(await cache.get('k')).toBeUndefined();
	});
});
