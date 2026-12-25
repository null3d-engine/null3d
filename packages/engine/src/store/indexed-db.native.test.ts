import { afterEach, describe, expect, test } from 'bun:test';
import type { NativeSaves } from '../host/types';
import { indexedDbStore } from './indexed-db.native';
import { NamedStore } from './store';
import type { Value } from './store-db';

/** Gives the script a host whose saved-games calls it supplies. */
function hostWith(saves: Partial<NativeSaves> | undefined): void {
	(globalThis as { __null3dHost?: unknown }).__null3dHost =
		saves === undefined ? undefined : { saves };
}

/** A host that refuses every call with one word of a fault. */
function refusing(fault: string, message = `failed: ${fault}`): NativeSaves {
	const reject = <T>(): Promise<T> => Promise.reject({ fault, message });
	return {
		get: () => reject(),
		set: () => reject(),
		delete: () => reject(),
		names: () => reject(),
	};
}

afterEach(() => hostWith(undefined));

describe('the native saved-games store', () => {
	test('keeps text and bytes as they are', async () => {
		const kept = new Map<string, Value>();
		hostWith({
			get: async (_store, name) => {
				const value = kept.get(name);
				if (value === undefined) return undefined;
				return typeof value === 'string' ? value : value.buffer;
			},
			set: async (_store, name, value) => {
				kept.set(name, typeof value === 'string' ? value : new Uint8Array(value));
			},
			delete: async (_store, name) => {
				kept.delete(name);
			},
			names: async () => [...kept.keys()].sort(),
		});
		const store = new NamedStore('game', indexedDbStore());
		await store.set('text', 'level 3 \u{1F3AE}');
		expect(await store.get('text')).toBe('level 3 \u{1F3AE}');
		const bytes = Uint8Array.of(0, 1, 2, 255);
		await store.set('bytes', bytes);
		expect(await store.get('bytes')).toEqual(bytes);
		expect(await store.names()).toEqual(['bytes', 'text']);
		await store.delete('text');
		expect(await store.get('text')).toBeUndefined();
	});

	test('names each fault with its engine error code', async () => {
		const faults: [string, string][] = [
			['damaged', 'E1603'],
			['total', 'E1604'],
			['room', 'E1605'],
			['storage', 'E1602'],
			['unknown', 'E1602'],
		];
		for (const [fault, code] of faults) {
			hostWith(refusing(fault));
			const store = new NamedStore('game', indexedDbStore());
			const calls: (() => Promise<unknown>)[] = [
				() => store.get('x'),
				() => store.set('x', 'value'),
				() => store.delete('x'),
				() => store.names(),
			];
			for (const call of calls) {
				const error = await call().then(
					() => undefined,
					(reason: { code?: string; message?: string }) => reason,
				);
				expect(error?.code).toBe(code);
				expect(error?.message).toContain(`failed: ${fault}`);
			}
		}
	});

	test('a host without the calls is a storage error', async () => {
		for (const saves of [undefined, {} as Partial<NativeSaves>]) {
			hostWith(saves);
			const store = new NamedStore('game', indexedDbStore());
			const error = await store.get('x').then(
				() => undefined,
				(reason: { code?: string }) => reason,
			);
			expect(error?.code).toBe('E1602');
		}
	});
});
