// The cases that every place which keeps a store's values must pass, in the browser and in an app.
// They use only the public call, so one list holds both to the same names, limits and order.

import { openStore, type Store } from '@null3d/engine/store';

const MB = 2 ** 20;

/** Stops the run unless `passes` holds. */
function check(what: string, passes: boolean, found: unknown = ''): void {
	if (!passes) throw new Error(`${what}: found ${String(found).slice(0, 200)}`);
}

/** The code of the error that a call rejects with, or `none`. */
async function codeOf(call: Promise<unknown>): Promise<string> {
	return call.then(
		() => 'none',
		(error: { code?: string }) => error.code ?? String(error),
	);
}

async function emptied(name: string): Promise<Store> {
	const store = await openStore(name);
	for (const value of await store.names()) await store.delete(value);
	return store;
}

const same = (a: unknown, b: Uint8Array) =>
	a instanceof Uint8Array && a.length === b.length && a.every((value, i) => value === b[i]);

const CASES: Record<string, () => Promise<void>> = {
	'text and bytes come back as they were': async () => {
		const store = await emptied('cases');
		check('a value that was never saved', (await store.get('none')) === undefined);
		const text = 'level 3, \u{1F3AE} é \0 end';
		await store.set('text', text);
		check('text', (await store.get('text')) === text);
		await store.set('empty', '');
		check('an empty text is a value', (await store.get('empty')) === '');
		await store.set('none-left', new Uint8Array(0));
		check('empty bytes are a value', same(await store.get('none-left'), new Uint8Array(0)));
		const all = Uint8Array.from({ length: 256 }, (_, i) => i);
		await store.set('bytes', all.buffer);
		check('bytes', same(await store.get('bytes'), all));
		await store.set('part', new DataView(all.buffer, 10, 4));
		check('a view saves its own bytes alone', same(await store.get('part'), all.subarray(10, 14)));
		await store.set('text', all);
		check('bytes take the place of text', same(await store.get('text'), all));
		await store.delete('text');
		check('a deleted value is gone', (await store.get('text')) === undefined);
		await store.delete('text');
	},
	'set copies the value at the call': async () => {
		const store = await emptied('cases');
		const bytes = Uint8Array.of(1, 2, 3);
		const saved = store.set('copy', bytes);
		bytes.fill(9);
		await saved;
		check('the copy', same(await store.get('copy'), Uint8Array.of(1, 2, 3)));
		const read = (await store.get('copy')) as Uint8Array;
		read.fill(7);
		check('a read is a copy too', same(await store.get('copy'), Uint8Array.of(1, 2, 3)));
	},
	'a name cannot reach outside its store': async () => {
		for (const name of ['', '../x', 'a/b', 'a\\b', 'a b', 'ä', 'a\n', 'a'.repeat(65), 'nul\0']) {
			check(`openStore ${name}`, (await codeOf(openStore(name))) === 'E1601');
			const store = await openStore('cases');
			check(`set ${name}`, (await codeOf(store.set(name, 'x'))) === 'E1601');
			check(`get ${name}`, (await codeOf(store.get(name))) === 'E1601');
			check(`delete ${name}`, (await codeOf(store.delete(name))) === 'E1601');
		}
		for (const name of [undefined, null, 7, ['a'], {}])
			check(`a name that is no text`, (await codeOf(openStore(name as string))) === 'E1601');
		const store = await emptied('cases');
		const odd = ['.', '..', '-', '__proto__', 'constructor', 'con', 'A', 'a', 'a'.repeat(64)];
		for (const name of odd) await store.set(name, `value of ${name}`);
		for (const name of odd) check(name, (await store.get(name)) === `value of ${name}`);
		const names = await store.names();
		check('names are sorted by code', names.join() === [...odd].sort().join(), names);
	},
	'two stores do not share a name': async () => {
		const [one, two] = [await emptied('cases'), await emptied('cases.2')];
		await one.set('x', '1');
		await two.set('x', '2');
		check('the first', (await one.get('x')) === '1');
		check('the names', (await two.names()).join() === 'x');
		await two.delete('x');
		check('a delete keeps the other store', (await one.get('x')) === '1');
	},
	'writes of one name end in the order of the calls': async () => {
		const store = await emptied('cases');
		const ended: number[] = [];
		const writes = Array.from({ length: 200 }, (_, i) =>
			store.set('turn', `${i}`).then(() => ended.push(i)),
		);
		check('a read waits for the writes before it', (await store.get('turn')) === '199');
		await Promise.all(writes);
		check('the order', ended.every((value, i) => value === i) && ended.length === 200, ended);
		const last = [store.set('turn', 'a'), store.delete('turn'), store.set('turn', 'b')];
		await Promise.all(last);
		check('a delete keeps its turn', (await store.get('turn')) === 'b');
		await Promise.all([store.set('turn', 'c'), store.set('turn', 'd'), store.delete('turn')]);
		check('a delete at the end', (await store.get('turn')) === undefined);
		// A read may find the value of a write that was called after it, and never an older one.
		const before = store.set('turn', 'before');
		const read = store.get('turn');
		const after = store.set('turn', 'after');
		const found = String(await read);
		check('a read between two writes', ['before', 'after'].includes(found), found);
		await Promise.all([before, after]);
		check('the later write stays', (await store.get('turn')) === 'after');
	},
	'a value over a limit changes nothing': async () => {
		const [store, other] = [await emptied('cases'), await emptied('cases.2')];
		await store.set('big', 'small');
		check('text', (await codeOf(store.set('big', 'x'.repeat(4 * MB + 1)))) === 'E1604');
		// Each of these letters takes two bytes, so the text is over the limit and its length is not.
		check('wide text', (await codeOf(store.set('big', 'é'.repeat(2 * MB + 1)))) === 'E1604');
		check('bytes', (await codeOf(store.set('big', new Uint8Array(4 * MB + 1)))) === 'E1604');
		check('the value before', (await store.get('big')) === 'small');
		await store.set('big', new Uint8Array(4 * MB));
		for (const name of ['1', '2', '3']) await store.set(name, new Uint8Array(4 * MB));
		// The limit holds for all stores together, so the second store takes what the first left.
		await other.set('rest', new Uint8Array(4 * MB));
		check('the total', (await codeOf(other.set('more', 'x'))) === 'E1604');
		check('no part of it is there', (await other.get('more')) === undefined);
		// A value that is refused does not take the good one that waits before it along.
		await other.set('rest', new Uint8Array(4 * MB - 50));
		const runs = other.set('more', 'x'.repeat(40));
		const waits = other.set('more', 'x'.repeat(45));
		const refused = codeOf(other.set('more', 'x'.repeat(60)));
		await Promise.all([runs, waits]);
		check('the value with no room', (await refused) === 'E1604');
		check('the good one is kept', (await other.get('more')) === 'x'.repeat(45));
		await store.set('1', new Uint8Array(4 * MB));
		await store.set('1', 'x');
		await other.set('more', 'x');
		await store.delete('2');
		await other.set('room', new Uint8Array(4 * MB - 2));
		await emptied('cases');
		await emptied('cases.2');
	},
	'what is neither text nor bytes is refused': async () => {
		const store = await emptied('cases');
		await store.set('kept', 'before');
		for (const value of [undefined, null, 7, { level: 1 }, [1, 2], 'half \uD83C', '\uDFAE half'])
			check(String(value), (await codeOf(store.set('kept', value as string))) === 'E1601');
		check('the value before', (await store.get('kept')) === 'before');
	},
};

/** Runs every case and gives the names of those that passed. The first that fails ends the run. */
export async function storeCases(): Promise<string[]> {
	const passed: string[] = [];
	for (const [name, run] of Object.entries(CASES)) {
		try {
			await run();
		} catch (error) {
			throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
		passed.push(name);
	}
	return passed;
}
