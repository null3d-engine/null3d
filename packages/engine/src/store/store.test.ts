import { describe, expect, test } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import { NamedStore } from './store';
import type { StoreDb, Value } from './store-db';

/** Keeps values in memory. Each write waits until the test lets it end. */
class SlowDb implements StoreDb {
	readonly values = new Map<string, Value>();
	readonly started: (Value | undefined)[] = [];
	private readonly waiting: ((error?: Error) => void)[] = [];

	async get(_store: string, name: string): Promise<Value | undefined> {
		return this.values.get(name);
	}
	set(_store: string, name: string, value: Value): Promise<void> {
		return this.write(value, () => this.values.set(name, value));
	}
	delete(_store: string, name: string): Promise<void> {
		return this.write(undefined, () => this.values.delete(name));
	}
	async names(): Promise<string[]> {
		return [...this.values.keys()].sort();
	}
	/** Ends the oldest write that runs, well or with an error, and lets the next one start. */
	async end(error?: Error): Promise<void> {
		this.waiting.shift()?.(error);
		await Bun.sleep(0);
	}
	private write(value: Value | undefined, keep: () => void): Promise<void> {
		this.started.push(value);
		return new Promise((resolve, reject) => {
			this.waiting.push((error) => {
				if (error) return reject(error);
				keep();
				resolve();
			});
		});
	}
}

function slowStore(): { db: SlowDb; store: NamedStore } {
	const db = new SlowDb();
	return { db, store: new NamedStore('game', db) };
}

describe('a store', () => {
	test('keeps only the newest of the writes that wait for one name', async () => {
		const { db, store } = slowStore();
		const ended: number[] = [];
		const save = (i: number) => store.set('level', `${i}`).then(() => ended.push(i));
		const writes = [save(0)];
		await Bun.sleep(0);
		writes.push(...[1, 2, 3, 4].map(save));
		await db.end();
		expect(db.values.get('level')).toBe('0');
		expect(ended).toEqual([0]);
		await db.end();
		await Promise.all(writes);
		expect(db.started).toEqual(['0', '4']);
		expect(ended).toEqual([0, 1, 2, 3, 4]);
	});

	test('keeps the value that waits when the newest is refused', async () => {
		const { db, store } = slowStore();
		const ended: string[] = [];
		const note = (text: string) =>
			[() => ended.push(text), () => ended.push(`not ${text}`)] as const;
		const calls = [store.set('level', 'a').then(...note('a'))];
		for (const text of ['bb', 'cccc', 'ddd', 'eeeee'])
			calls.push(store.set('level', text).then(...note(text)));
		const read = store.get('level');
		await Bun.sleep(0);
		await db.end();
		// The longest is tried first. `ddd` takes the place of `cccc`, which is no smaller.
		await db.end(new EngineError('E1604', 'too large'));
		expect(ended).toEqual(['a']);
		await db.end();
		await Promise.all(calls);
		expect(db.started).toEqual(['a', 'eeeee', 'ddd']);
		expect(ended).toEqual(['a', 'bb', 'cccc', 'ddd', 'not eeeee']);
		expect(await read).toBe('ddd');
	});

	test('gives each call its error when nothing can be written, and goes on', async () => {
		const { db, store } = slowStore();
		const first = store.set('level', 'a');
		const later = ['b', 'cc'].map((text) => store.set('level', text).catch((error) => error));
		await db.end();
		await first;
		const fault = new EngineError('E1605', 'full');
		await db.end(fault);
		await db.end(fault);
		expect(await Promise.all(later)).toEqual([fault, fault]);
		expect(await store.get('level')).toBe('a');
		const next = store.set('level', 'd');
		await db.end();
		await next;
		expect(await store.get('level')).toBe('d');
	});

	test('reads after the writes before it, also where one failed', async () => {
		const { db, store } = slowStore();
		const write = store.set('level', 'a').catch(() => 'failed');
		const [value, names] = [store.get('level'), store.names()];
		await Bun.sleep(0);
		await db.end(new Error('no room'));
		expect(await write).toBe('failed');
		expect(await value).toBeUndefined();
		expect(await names).toEqual([]);
	});

	test('does not let one name wait for another', async () => {
		const { db, store } = slowStore();
		const writes = [store.set('a', '1'), store.set('b', '2')];
		await Bun.sleep(0);
		expect(db.started).toEqual(['1', '2']);
		await db.end();
		await db.end();
		await Promise.all(writes);
	});

	test('keeps a delete in its turn', async () => {
		const { db, store } = slowStore();
		const writes = [store.set('a', '1')];
		await Bun.sleep(0);
		writes.push(store.delete('a'), store.set('a', '2'), store.delete('a'));
		await db.end();
		await db.end();
		await Promise.all(writes);
		expect(db.started).toEqual(['1', undefined]);
		expect(await store.get('a')).toBeUndefined();
	});

	test('passes a failed read on', async () => {
		const { db, store } = slowStore();
		const fault = new EngineError('E1602', 'the disk failed');
		db.get = () => Promise.reject(fault);
		expect(await store.get('level').catch((error) => error)).toBe(fault);
	});
});
