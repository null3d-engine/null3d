// The stores' values in a native app. The host keeps each value in a file of its own and has one
// writer for the whole app, so every scene and worker shares one order and one total.

import { EngineError } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { nativeHostHooks } from '../host/native-hooks';
import type { NativeSaves } from '../host/types';
import type { StoreDb, Value } from './store-db';

/** The error code of each word by which the host names a fault. */
const CODES: Readonly<Record<string, ErrorCode>> = {
	damaged: 'E1603',
	total: 'E1604',
	room: 'E1605',
};

/** The host's calls for saved games. */
function saves(): NativeSaves {
	const found = nativeHostHooks()?.saves;
	if (!found)
		throw new EngineError('E1602', 'this app was built without the calls for saved games.');
	return found;
}

/** Makes one call of the host, and gives its fault an engine error's code. */
async function ask<T>(call: (host: NativeSaves) => Promise<T>): Promise<T> {
	try {
		return await call(saves());
	} catch (error) {
		if (error instanceof EngineError) throw error;
		const { fault = '', message = String(error) } = error as { fault?: string; message?: string };
		throw new EngineError(CODES[fault] ?? 'E1602', message);
	}
}

class AppStore implements StoreDb {
	async get(store: string, name: string): Promise<Value | undefined> {
		const value = await ask((host) => host.get(store, name));
		return value === undefined || typeof value === 'string' ? value : new Uint8Array(value);
	}

	set(store: string, name: string, value: Value): Promise<void> {
		return ask((host) => host.set(store, name, typeof value === 'string' ? value : value.buffer));
	}

	delete(store: string, name: string): Promise<void> {
		return ask((host) => host.delete(store, name));
	}

	names(store: string): Promise<string[]> {
		return ask((host) => host.names(store));
	}
}

/** The place that keeps the values of every store in this app. */
export function indexedDbStore(): StoreDb {
	return new AppStore();
}
