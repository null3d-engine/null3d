// The cache of derived data in IndexedDB, for a sketch that passes `indexedDbCache()` to
// `defineSketch`'s `cache` option. The engine's own store, the origin private file system, reads
// faster in the measurements of D-311, so no page uses this store unless its sketch asks for it.
//
// A store keeps two IndexedDB object stores: an entry's bytes, and its metadata. The metadata holds
// the producer, the version, the hour of the last use and the entry's size, so a trim reads the
// small records alone. An entry's bytes start with the same header as the engine's own store: a
// mark, the hour, the length, a check and the key. A read that finds another key, length or check
// misses, so a damaged entry is made again and written over.
//
// Every step may fail: a private window may refuse the database, storage can be full, and the
// browser can delete the origin's storage under pressure. Each failure is a miss, or a write that
// does not happen, and the load makes its data as it would without the cache. Opening the database
// has a time limit, so a browser that never answers costs one wait per thread. Writes start after
// the call that asks for them returns, and wait in memory up to a limit; a write past it is
// dropped.
//
// This module imports no engine module but the errors and the cache's own helpers.

import { EngineError } from '../errors/engine-error';
import { indexedDb, storageEstimate } from '../host/services/storage';
import { setTimeout } from '../host/services/timers';
import {
	budgetOf,
	type CacheStore,
	type DerivedCache,
	entryHead,
	entryName,
	OPEN_LIMIT_MS,
	readEntry,
	TOUCH_HOURS,
	WRITING_MAX_BYTES,
	withinTime,
} from './derived-cache';

/**
 * The options of `indexedDbCache`.
 *
 * @category api/assets
 */
export interface IndexedDbCacheOptions {
	/**
	 * The most bytes that the store keeps: a whole number of bytes above 0. Past it, the store
	 * deletes the entries used longest ago until the rest fit. Without it, the store keeps a tenth
	 * of the storage that the browser allows the page's origin, as the engine's own store does.
	 */
	maxBytes?: number;
	/**
	 * The database's name. The default keeps one database for every store on the origin. Give each
	 * store its own name when their entries must not share a budget or a version.
	 */
	database?: string;
}

/** The database that a store uses when its options name none. */
const DEFAULT_DATABASE = 'null3d-derived';

/** The version of the database's layout. A new layout starts with a new database name. */
const DATABASE_VERSION = 1;
const ENTRIES = 'entries';
const META = 'meta';

/** The writes that run at once. */
const WRITERS = 4;

/** An entry's bytes: the header and then the producer's data. */
interface EntryRecord {
	id: string;
	file: Uint8Array;
}

/** An entry's metadata, which a trim and a version's cleanup read. */
export interface MetaRecord {
	id: string;
	name: string;
	version: string;
	hour: number;
	size: number;
}

/**
 * The operations that an IndexedDB store needs. Tests give an implementation in memory. Every call
 * resolves, also when the database refuses: a failed read is no entry, and a failed write is a
 * write that does not happen.
 */
export interface EntryDb {
	/** An entry's bytes and the hour of its last use, or undefined. */
	read(id: string): Promise<{ file: Uint8Array; hour: number } | undefined>;
	/** Keeps an entry's metadata and bytes. */
	write(meta: MetaRecord, file: Uint8Array): Promise<void>;
	/** Gives an entry a new hour of last use. */
	touch(id: string, hour: number): Promise<void>;
	/** The metadata of every entry of a producer, of every version. */
	metasOf(name: string): Promise<readonly MetaRecord[]>;
	/** The metadata of every entry. */
	metas(): Promise<readonly MetaRecord[]>;
	/** Deletes the entries whose ids are `ids`. */
	delete(ids: readonly string[]): Promise<void>;
	/** Deletes every entry. */
	clear(): Promise<void>;
	/** The storage that the browser allows the page's origin, in bytes, or undefined. */
	quota(): Promise<number | undefined>;
}

/** The key that names an entry of a namespace to the header's check. */
const keyOf = (name: string, version: string, key: string) => `${name}\n${version}\n${key}`;

/** Opens the database, or gives undefined where the browser refuses or does not answer. */
function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase | undefined> {
	const opening = new Promise<IDBDatabase | undefined>((resolve) => {
		let settled = false;
		const finish = (db: IDBDatabase | undefined) => {
			if (settled) {
				db?.close();
				return;
			}
			settled = true;
			resolve(db);
		};
		try {
			const request = factory.open(name, DATABASE_VERSION);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(ENTRIES))
					db.createObjectStore(ENTRIES, { keyPath: 'id' });
				if (!db.objectStoreNames.contains(META)) {
					const meta = db.createObjectStore(META, { keyPath: 'id' });
					meta.createIndex('name', 'name');
				}
			};
			request.onsuccess = () => finish(request.result);
			request.onerror = () => finish(undefined);
			request.onblocked = () => finish(undefined);
		} catch {
			finish(undefined);
		}
	});
	return withinTime(opening, OPEN_LIMIT_MS, (db) => db?.close());
}

/** The browser's database, through the operations that the store uses. */
class IndexedDbEntries implements EntryDb {
	private readonly opened: Promise<IDBDatabase | undefined>;

	constructor(factory: IDBFactory | undefined, database: string) {
		this.opened = factory ? openDatabase(factory, database) : Promise.resolve(undefined);
	}

	async read(id: string): Promise<{ file: Uint8Array; hour: number } | undefined> {
		const db = await this.opened;
		if (!db) return undefined;
		return new Promise((resolve) => {
			try {
				const tx = db.transaction([META, ENTRIES], 'readonly');
				const meta = tx.objectStore(META).get(id);
				const entry = tx.objectStore(ENTRIES).get(id);
				tx.oncomplete = () => {
					const found = meta.result as MetaRecord | undefined;
					const bytes = entry.result as EntryRecord | undefined;
					resolve(found && bytes?.file ? { file: bytes.file, hour: found.hour } : undefined);
				};
				tx.onerror = () => resolve(undefined);
				tx.onabort = () => resolve(undefined);
			} catch {
				resolve(undefined);
			}
		});
	}

	async write(meta: MetaRecord, file: Uint8Array): Promise<void> {
		const db = await this.opened;
		if (!db) return;
		await new Promise<void>((resolve) => {
			try {
				const tx = db.transaction([META, ENTRIES], 'readwrite');
				tx.objectStore(META).put(meta);
				tx.objectStore(ENTRIES).put({ id: meta.id, file } satisfies EntryRecord);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async touch(id: string, hour: number): Promise<void> {
		const db = await this.opened;
		if (!db) return;
		await new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(META, 'readwrite');
				const store = tx.objectStore(META);
				const request = store.get(id);
				request.onsuccess = () => {
					const found = request.result as MetaRecord | undefined;
					if (found) store.put({ ...found, hour });
				};
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async metasOf(name: string): Promise<readonly MetaRecord[]> {
		const db = await this.opened;
		if (!db) return [];
		return new Promise((resolve) => {
			try {
				const tx = db.transaction(META, 'readonly');
				const request = tx.objectStore(META).index('name').getAll(name);
				tx.oncomplete = () => resolve((request.result as MetaRecord[] | undefined) ?? []);
				tx.onerror = () => resolve([]);
				tx.onabort = () => resolve([]);
			} catch {
				resolve([]);
			}
		});
	}

	async metas(): Promise<readonly MetaRecord[]> {
		const db = await this.opened;
		if (!db) return [];
		return new Promise((resolve) => {
			try {
				const tx = db.transaction(META, 'readonly');
				const request = tx.objectStore(META).getAll();
				tx.oncomplete = () => resolve((request.result as MetaRecord[] | undefined) ?? []);
				tx.onerror = () => resolve([]);
				tx.onabort = () => resolve([]);
			} catch {
				resolve([]);
			}
		});
	}

	async delete(ids: readonly string[]): Promise<void> {
		if (ids.length === 0) return;
		const db = await this.opened;
		if (!db) return;
		await new Promise<void>((resolve) => {
			try {
				const tx = db.transaction([META, ENTRIES], 'readwrite');
				for (const id of ids) {
					tx.objectStore(META).delete(id);
					tx.objectStore(ENTRIES).delete(id);
				}
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async clear(): Promise<void> {
		const db = await this.opened;
		if (!db) return;
		await new Promise<void>((resolve) => {
			try {
				const tx = db.transaction([META, ENTRIES], 'readwrite');
				tx.objectStore(META).clear();
				tx.objectStore(ENTRIES).clear();
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async quota(): Promise<number | undefined> {
		try {
			const estimate = await storageEstimate();
			return estimate?.quota;
		} catch {
			return undefined;
		}
	}
}

/** A write that waits: its metadata, its header and the bytes that follow it. */
interface Write {
	meta: MetaRecord;
	head: Uint8Array;
	bytes: Uint8Array;
	done(): void;
}

/**
 * The store's namespaces, its writes and its budget, over any `EntryDb`. The engine's own store
 * uses the same helpers, so an entry's header and check match both.
 */
export class EntryCacheStore implements CacheStore {
	private readonly namespaces = new Map<string, DerivedCache>();
	private readonly queue: Write[] = [];
	/** The promises of the writes that have not ended, so `clear` waits for them. */
	private readonly pendingWrites = new Set<Promise<void>>();
	/** Bytes that waiting and running writes hold. */
	private writing = 0;
	/** Writes under way. The last one to end keeps the cache within its budget. */
	private running = 0;
	/** The store's budget in bytes, once the browser's estimate or an option gives it. */
	private budget: number | undefined;
	/** The trim under way, or the last one. */
	private trimming = Promise.resolve();

	constructor(
		private readonly entries: EntryDb,
		private readonly maxBytes: number | undefined = undefined,
		private readonly now: () => number = () => Date.now(),
	) {}

	namespace(name: string, version: string): DerivedCache {
		const id = `${name}\n${version}`;
		let namespace = this.namespaces.get(id);
		if (!namespace) {
			namespace = this.makeNamespace(name, version);
			this.namespaces.set(id, namespace);
			void this.dropOtherVersions(name, version);
		}
		return namespace;
	}

	async clear(): Promise<void> {
		await Promise.all([...this.pendingWrites]);
		await this.entries.clear();
	}

	/** The hours since 1970, which entries keep as the time of their last use. */
	private hour(): number {
		return Math.floor(this.now() / 3_600_000);
	}

	private makeNamespace(name: string, version: string): DerivedCache {
		return {
			name,
			version,
			get: async (key) => {
				const fullKey = keyOf(name, version, key);
				const id = entryName(fullKey);
				const entry = await this.entries.read(id);
				if (!entry) return undefined;
				const whole = readEntry(entry.file, fullKey);
				if (!whole) return undefined;
				const hour = this.hour();
				if (hour - entry.hour >= TOUCH_HOURS) void this.entries.touch(id, hour);
				return whole.bytes;
			},
			put: (key, bytes) => this.put(keyOf(name, version, key), name, version, bytes),
		};
	}

	/**
	 * Keeps the bytes of `fullKey` once the write that the call queues runs. The bytes wait in
	 * memory, so a write past the limit is dropped.
	 */
	private put(fullKey: string, name: string, version: string, bytes: Uint8Array): Promise<void> {
		const head = entryHead(fullKey, bytes, this.hour());
		const size = head.length + bytes.length;
		if (this.writing + size > WRITING_MAX_BYTES) return Promise.resolve();
		this.writing += size;
		const written = new Promise<void>((done) => {
			this.queue.push({
				meta: { id: entryName(fullKey), name, version, hour: this.hour(), size },
				head,
				bytes,
				done,
			});
			setTimeout(() => this.drain(), 0);
		});
		this.pendingWrites.add(written);
		void written.finally(() => this.pendingWrites.delete(written));
		return written;
	}

	/** Starts the waiting writes, a few at a time. */
	private drain(): void {
		while (this.running < WRITERS && this.queue.length > 0) {
			const write = this.queue.shift() as Write;
			this.running++;
			void this.write(write).finally(() => {
				this.writing -= write.meta.size;
				this.running--;
				write.done();
				if (this.queue.length > 0) this.drain();
				else if (this.running === 0) void this.trim();
			});
		}
	}

	/** Writes one entry whole. */
	private async write({ meta, head, bytes }: Write): Promise<void> {
		const file = new Uint8Array(meta.size);
		file.set(head);
		file.set(bytes, head.length);
		await this.entries.write(meta, file);
	}

	/**
	 * Deletes the entries used longest ago until the rest fit in the budget. Trims run one after
	 * another, so two never count the same deleted entry.
	 */
	trim(): Promise<void> {
		this.trimming = this.trimming.then(() => this.trimNow());
		return this.trimming;
	}

	private async trimNow(): Promise<void> {
		const budget = await this.budgetBytes();
		if (budget === undefined) return;
		const metas = await this.entries.metas();
		let total = metas.reduce((sum, { size }) => sum + size, 0);
		if (total <= budget) return;
		const oldest = [...metas].sort((a, b) => a.hour - b.hour);
		const doomed: string[] = [];
		for (const { id, size } of oldest) {
			if (total <= budget) break;
			doomed.push(id);
			total -= size;
		}
		await this.entries.delete(doomed);
	}

	/** The store's budget: its option, or a share of the browser's allowance. */
	private async budgetBytes(): Promise<number | undefined> {
		if (this.maxBytes !== undefined) return this.maxBytes;
		if (this.budget !== undefined) return this.budget;
		const quota = await this.entries.quota();
		if (quota) this.budget = budgetOf(quota);
		return this.budget;
	}

	/** Deletes the entries of a producer's other versions. */
	private async dropOtherVersions(name: string, version: string): Promise<void> {
		const metas = await this.entries.metasOf(name);
		const ids = metas.filter((meta) => meta.version !== version).map(({ id }) => id);
		await this.entries.delete(ids);
	}
}

/**
 * A cache store in IndexedDB, for `defineSketch`'s `cache` option. It keeps the engine's derived
 * data, such as transcoded KTX2 textures, and the namespaces that `assets.cache` gives, in the
 * browser's IndexedDB. The engine's own store, in the origin private file system, reads faster, so
 * use this one where the page must keep its data in IndexedDB, such as beside a host's own records.
 *
 * A store keeps one budget across its namespaces. Past it, it deletes the entries used longest ago.
 * A read that finds a damaged entry misses, so the load makes it again. Every failure of the
 * database is a miss, never an error. The store object belongs to the thread that makes it, so
 * create it in the sketch's module, where the sketch runs, or on the page's thread when the sketch
 * runs there.
 *
 * Throws E1213 when `maxBytes` is not a whole number of bytes above 0.
 *
 * @category api/assets
 */
export function indexedDbCache(options: IndexedDbCacheOptions = {}): CacheStore {
	const { maxBytes, database } = options;
	if (maxBytes !== undefined && !(Number.isSafeInteger(maxBytes) && maxBytes > 0))
		throw new EngineError(
			'E1213',
			`indexedDbCache() got maxBytes ${String(maxBytes)}, which is not a whole number of bytes above 0.`,
		);
	return new EntryCacheStore(
		new IndexedDbEntries(indexedDb() as IDBFactory, database ?? DEFAULT_DATABASE),
		maxBytes,
	);
}
