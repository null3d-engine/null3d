// What a store needs from the place that keeps its values. The browser's is IndexedDB.

import { EngineError } from '../errors/engine-error';

/** The most bytes that one value takes. */
export const VALUE_LIMIT = 4 * 2 ** 20;
/** The most bytes that the values of all stores take together. */
export const TOTAL_LIMIT = 20 * 2 ** 20;

/** A value as a store keeps it. */
export type Value = string | Uint8Array<ArrayBuffer>;

/**
 * Keeps values under the name of their store and their own name. Every call rejects with an
 * EngineError when it fails, so a failed read never looks like a value that was never saved.
 */
export interface StoreDb {
	get(store: string, name: string): Promise<Value | undefined>;
	/** Keeps a value of `bytes` bytes. Resolves once it is stored for good. */
	set(store: string, name: string, value: Value, bytes: number): Promise<void>;
	delete(store: string, name: string): Promise<void>;
	/** The names of a store's values, in the order of their characters' codes. */
	names(store: string): Promise<string[]>;
}

/** The error of a value that does not fit beside the `others` bytes of the values already kept. */
export function overTotal(name: string, bytes: number, others: number): EngineError {
	return new EngineError(
		'E1604',
		`"${name}" takes ${bytes} bytes, and the other saved values take ${others}. All stores together keep at most ${TOTAL_LIMIT} bytes.`,
	);
}
