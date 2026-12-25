// The stores' values in IndexedDB. One database holds every store of the web address: the values, and
// their sizes apart from them, so a write adds up the sizes without reading a value. The check of the
// total and the write share one transaction, so two tabs cannot pass the limit together.
//
// A write counts as done when its transaction completes with strict durability, which asks the browser
// to put the data on the disk first. Where the browser reports a full disk, it aborts the transaction.

import { EngineError } from '../errors/engine-error';
import { indexedDb } from '../host/services/storage';
import { clearTimeout, setTimeout } from '../host/services/timers';
import { overTotal, type StoreDb, TOTAL_LIMIT, type Value } from './store-db';

const DATABASE = 'null3d-store';
const DATABASE_VERSION = 1;
const VALUES = 'values';
const SIZES = 'sizes';

/** How long a browser may take to open the database before a call gives up, in milliseconds. */
const OPEN_LIMIT_MS = 10_000;

/** The error of a browser that cannot open, read or write the database. */
function failed(what: string, cause: unknown): EngineError {
	const why =
		typeof cause === 'object' && cause !== null
			? (cause as { name?: unknown; message?: unknown })
			: undefined;
	const name = typeof why?.name === 'string' ? why.name : '';
	const message = typeof why?.message === 'string' ? why.message : '';
	if (name === 'QuotaExceededError')
		return new EngineError('E1605', `the browser has no room for ${what}: ${message}`);
	const reason = name || message ? `${name}: ${message}` : String(cause ?? 'no reason given');
	return new EngineError('E1602', `the browser failed at ${what}. ${reason}`);
}

/** The connection that every store of this thread shares, or undefined before the first use. */
let connection: Promise<IDBDatabase> | undefined;

/** Forgets a connection that ended or never opened, so that the next call opens another. */
function forget(ended: Promise<IDBDatabase>): void {
	if (connection === ended) connection = undefined;
}

function connect(): Promise<IDBDatabase> {
	if (connection) return connection;
	const opening = new Promise<IDBDatabase>((resolve, reject) => {
		const fail = (cause: unknown) => reject(failed('opening its storage', cause));
		const timer = setTimeout(
			() => fail(`It gave no answer in ${OPEN_LIMIT_MS} ms.`),
			OPEN_LIMIT_MS,
		);
		try {
			const factory = indexedDb() as IDBFactory | undefined;
			if (factory === undefined) throw new Error('IndexedDB is not available in this context.');
			const request = factory.open(DATABASE, DATABASE_VERSION);
			request.onupgradeneeded = () => {
				request.result.createObjectStore(VALUES);
				request.result.createObjectStore(SIZES);
			};
			request.onerror = () => {
				clearTimeout(timer);
				fail(request.error);
			};
			request.onsuccess = () => {
				clearTimeout(timer);
				const db = request.result;
				if (connection !== opening) {
					db.close();
					return;
				}
				// The browser may close the database, and a newer page in another tab may ask for that.
				db.onclose = () => forget(opening);
				db.onversionchange = () => {
					forget(opening);
					db.close();
				};
				resolve(db);
			};
		} catch (error) {
			clearTimeout(timer);
			fail(error);
		}
	});
	connection = opening;
	opening.catch(() => forget(opening));
	return opening;
}

/** Starts a transaction, on a new connection where the browser has closed the one at hand. */
async function begin(mode: IDBTransactionMode): Promise<IDBTransaction> {
	const start = (db: IDBDatabase) =>
		db.transaction([VALUES, SIZES], mode, { durability: 'strict' });
	const used = connect();
	const db = await used;
	try {
		return start(db);
	} catch {
		forget(used);
		return start(await connect());
	}
}

/**
 * Runs `work` in one transaction and gives its request's result once the transaction has completed.
 * `work` may end the transaction with an error of its own.
 */
async function run<T>(
	what: string,
	mode: IDBTransactionMode,
	work: (
		values: IDBObjectStore,
		sizes: IDBObjectStore,
		refuse: (error: EngineError) => void,
	) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
	let refused: EngineError | undefined;
	try {
		const transaction = await begin(mode);
		return await new Promise<T | undefined>((resolve, reject) => {
			const request = work(
				transaction.objectStore(VALUES),
				transaction.objectStore(SIZES),
				(error) => {
					refused = error;
					transaction.abort();
				},
			);
			transaction.oncomplete = () => resolve(request?.result);
			transaction.onabort = () => reject(refused ?? transaction.error);
		});
	} catch (error) {
		throw error instanceof EngineError ? error : failed(what, error);
	}
}

class IndexedDbStore implements StoreDb {
	async get(store: string, name: string): Promise<Value | undefined> {
		const value = await run<unknown>(`reading "${name}"`, 'readonly', (values) =>
			values.get([store, name]),
		);
		if (value === undefined || typeof value === 'string') return value;
		if (value instanceof Uint8Array) return value as Uint8Array<ArrayBuffer>;
		throw new EngineError('E1603', `"${name}" in the store "${store}" is neither text nor bytes.`);
	}

	async set(store: string, name: string, value: Value, bytes: number): Promise<void> {
		const key = [store, name];
		await run(`saving "${name}"`, 'readwrite', (values, sizes, refuse) => {
			const own = sizes.get(key);
			const all: IDBRequest<number[]> = sizes.getAll();
			all.onsuccess = () => {
				const total = all.result.reduce((sum, size) => sum + size, 0);
				const others = total - ((own.result as number | undefined) ?? 0);
				if (others + bytes > TOTAL_LIMIT) return refuse(overTotal(name, bytes, others));
				// An error that leaves this listener would end the transaction without its reason.
				try {
					values.put(value, key);
					sizes.put(bytes, key);
				} catch (error) {
					refuse(failed(`saving "${name}"`, error));
				}
			};
			return undefined;
		});
	}

	async delete(store: string, name: string): Promise<void> {
		await run(`deleting "${name}"`, 'readwrite', (values, sizes) => {
			values.delete([store, name]);
			sizes.delete([store, name]);
			return undefined;
		});
	}

	async names(store: string): Promise<string[]> {
		const keys = await run('listing the saved names', 'readonly', (_values, sizes) =>
			sizes.getAllKeys(),
		);
		return (keys ?? [])
			.filter((key) => Array.isArray(key) && key[0] === store)
			.map((key) => (key as [string, string])[1])
			.sort();
	}
}

/** The place in the browser that keeps the values of every store of the web address. */
export function indexedDbStore(): StoreDb {
	return new IndexedDbStore();
}
