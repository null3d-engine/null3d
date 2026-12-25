// The store that keeps a game's progress: small named values that outlive the page. This module
// checks names and values and keeps the order of the calls. The place that keeps the bytes is in
// indexed-db.ts.
//
// A write ends only once its value is stored for good. While one write of a name runs, newer values
// wait, and then only the newest is written. An older one waits beside it only while it is smaller: it
// is what the store keeps if the newest is refused, as for want of room. So a game that saves in every
// frame holds about two values in memory and not a queue of them. A read waits for the writes before it.

import { EngineError } from '../errors/engine-error';
import { utf8Encode } from '../host/services/text';
import { indexedDbStore } from './indexed-db';
import { type StoreDb, VALUE_LIMIT, type Value } from './store-db';

/**
 * Named values that outlive the page, such as a game's progress. Each call rejects when it fails, so
 * a failed read never looks like a value that was never saved.
 *
 * @category api/store
 */
export interface Store {
	/** The store's name. */
	readonly name: string;
	/**
	 * The value that was saved under a name: text as a string and bytes as a `Uint8Array`. It is
	 * `undefined` only when the store holds no value of that name.
	 */
	get(name: string): Promise<string | Uint8Array<ArrayBuffer> | undefined>;
	/**
	 * Saves text or bytes under a name, in place of the value before. The store copies the value at
	 * the call. The promise resolves once this value or a newer one is stored for good. When it
	 * rejects, the store holds the value of the last call that it took, except in a native app after
	 * the file changed: then the new value may already be in place, so read the name again.
	 */
	set(name: string, value: string | ArrayBuffer | ArrayBufferView): Promise<void>;
	/**
	 * Deletes the value of a name. A name with no value is no error. In a native app, a failed
	 * delete can leave the name already gone.
	 */
	delete(name: string): Promise<void>;
	/** The names of the store's values, sorted. */
	names(): Promise<string[]>;
}

/** The names that a store and its values may have. They become file names in an app. */
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
/** Half of a character pair on its own, which text in UTF-8 cannot hold. */
const HALF_PAIR = /\p{Surrogate}/u;

function checkName(call: string, name: unknown): void {
	if (typeof name === 'string' && NAME.test(name)) return;
	throw new EngineError(
		'E1601',
		`${call} got the name ${typeof name === 'string' ? JSON.stringify(name.slice(0, 80)) : typeof name}, which is not 1 to 64 letters, digits, dots, dashes and underscores.`,
	);
}

/** A copy of a value, and how many bytes it takes. */
function copyOf(name: string, value: unknown): { value: Value; bytes: number } {
	const tooLarge = (size: string) =>
		new EngineError(
			'E1604',
			`"${name}" takes ${size} bytes, and one value takes at most ${VALUE_LIMIT}.`,
		);
	if (typeof value === 'string') {
		// Text takes at least a byte for each of its units, so a long one needs no count.
		if (value.length > VALUE_LIMIT) throw tooLarge(`over ${VALUE_LIMIT}`);
		if (HALF_PAIR.test(value))
			throw new EngineError(
				'E1601',
				`"${name}" got text with half of a character pair, which no file can hold as text.`,
			);
		const bytes = utf8Encode(value).length;
		if (bytes > VALUE_LIMIT) throw tooLarge(`${bytes}`);
		return { value, bytes };
	}
	if (!(value instanceof ArrayBuffer) && !ArrayBuffer.isView(value))
		throw new EngineError(
			'E1601',
			`"${name}" got a value of type ${value === null ? 'null' : typeof value}, which is neither text nor bytes.`,
		);
	if (value.byteLength > VALUE_LIMIT) throw tooLarge(`${value.byteLength}`);
	const bytes = ArrayBuffer.isView(value)
		? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
		: new Uint8Array(value);
	return { value: new Uint8Array(bytes), bytes: bytes.length };
}

/** A value that waits to be written, and the calls that end with it. `undefined` deletes the name. */
interface Write {
	readonly value: Value | undefined;
	readonly bytes: number;
	readonly calls: { resolve(): void; reject(error: unknown): void }[];
}

/** The writes of one name that have not ended. */
interface Line {
	/** The values that wait, each with more bytes than the one before it. */
	waiting: Write[];
	/** Ends with the newest call, well or not. */
	last: Promise<void>;
}

/** A store over any place that keeps values. */
export class NamedStore implements Store {
	/** The names with writes that have not ended. */
	private readonly lines = new Map<string, Line>();

	constructor(
		readonly name: string,
		private readonly db: StoreDb,
	) {}

	async get(name: string): Promise<string | Uint8Array<ArrayBuffer> | undefined> {
		checkName('get()', name);
		await this.lines.get(name)?.last;
		return this.db.get(this.name, name);
	}

	async set(name: string, value: string | ArrayBuffer | ArrayBufferView): Promise<void> {
		checkName('set()', name);
		const copy = copyOf(name, value);
		await this.write(name, copy.value, copy.bytes);
	}

	async delete(name: string): Promise<void> {
		checkName('delete()', name);
		await this.write(name, undefined, 0);
	}

	async names(): Promise<string[]> {
		await Promise.all([...this.lines.values()].map((line) => line.last));
		return this.db.names(this.name);
	}

	/** Adds a write to the line of its name, and starts the line where none runs. */
	private write(name: string, value: Value | undefined, bytes: number): Promise<void> {
		const line = this.lines.get(name);
		const write: Write = { value, bytes, calls: [] };
		const waiting = line?.waiting ?? [];
		// A value that is no larger fits wherever the one before it fits, so it takes its place.
		while (waiting.length > 0 && (waiting.at(-1) as Write).bytes >= bytes)
			write.calls.unshift(...(waiting.pop() as Write).calls);
		waiting.push(write);
		const done = new Promise<void>((resolve, reject) => write.calls.push({ resolve, reject }));
		const last = done.catch(() => {});
		if (line) line.last = last;
		else {
			const started: Line = { waiting, last };
			this.lines.set(name, started);
			void this.run(name, started);
		}
		return done;
	}

	/** Writes the values of a line until none waits. */
	private async run(name: string, line: Line): Promise<void> {
		while (line.waiting.length > 0) {
			const writes = line.waiting;
			line.waiting = [];
			const ends: (() => void)[] = [];
			// The newest value that the store takes ends the older ones too.
			let stored = false;
			for (const { value, bytes, calls } of writes.toReversed()) {
				try {
					if (!stored) await this.keep(name, value, bytes);
					stored = true;
					ends.unshift(...calls.map((call) => call.resolve));
				} catch (error) {
					ends.unshift(...calls.map((call) => () => call.reject(error)));
				}
			}
			if (line.waiting.length === 0) this.lines.delete(name);
			for (const end of ends) end();
		}
	}

	private keep(name: string, value: Value | undefined, bytes: number): Promise<void> {
		return value === undefined
			? this.db.delete(this.name, name)
			: this.db.set(this.name, name, value, bytes);
	}
}

/** The stores that this thread has opened, so that every caller of one store shares its writes. */
const opened = new Map<string, NamedStore>();

/**
 * Opens a store that keeps named values after the page closes, and makes it at the first use. Call it
 * in the sketch or on the page.
 *
 * A name has 1 to 64 letters, digits, dots, dashes and underscores. A value takes at most 4 MB, and
 * all stores of the web address together keep at most 20 MB.
 *
 * ```ts
 * const store = await openStore('game');
 * const saved = await store.get('progress');
 * const progress = typeof saved === 'string' ? JSON.parse(saved) : { level: 1 };
 * await store.set('progress', JSON.stringify(progress));
 * ```
 *
 * @category api/store
 */
export async function openStore(name: string): Promise<Store> {
	checkName('openStore()', name);
	let store = opened.get(name);
	if (!store) {
		store = new NamedStore(name, indexedDbStore());
		opened.set(name, store);
	}
	// A browser that refuses storage says so here, before the game relies on it.
	await store.names();
	return store;
}
