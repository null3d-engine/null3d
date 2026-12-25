import { afterEach, describe, expect, test } from 'bun:test';
import {
	createMessageChannel,
	openBroadcastChannel,
	setWorkerMessageHandler,
	workerErrorEvent,
	workerPostMessage,
} from './messaging.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = [
	'MessageChannel',
	'BroadcastChannel',
	'ErrorEvent',
	'postMessage',
	'onmessage',
] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the messaging host service', () => {
	test('makes channels and broadcast channels from the current globals', () => {
		const port = { id: 1 };
		class FakeChannel {
			port1 = port;
			port2 = { id: 2 };
		}
		const broadcast = { name: 'topic' };
		class FakeBroadcast {
			constructor(readonly name: string) {
				expect(this.name).toBe(broadcast.name);
			}
		}
		define('MessageChannel', FakeChannel);
		define('BroadcastChannel', FakeBroadcast);
		expect(createMessageChannel().port1).toBe(port as unknown as MessagePort);
		expect(openBroadcastChannel('topic')).toBeInstanceOf(FakeBroadcast);
		define('BroadcastChannel', undefined);
		expect(openBroadcastChannel('topic')).toBeUndefined();
		define('MessageChannel', undefined);
		expect(() => createMessageChannel()).toThrow(/MessageChannel/);
	});

	test('sets the worker handler, posts messages and builds error events', () => {
		const posted: unknown[] = [];
		const handler = () => {};
		define('postMessage', (message: unknown, ...rest: unknown[]) =>
			posted.push([message, ...rest]),
		);
		setWorkerMessageHandler(handler);
		expect(GLOBALS.onmessage).toBe(handler);
		setWorkerMessageHandler(null);
		expect(GLOBALS.onmessage).toBeNull();
		workerPostMessage({ n: 1 });
		const buffer = new ArrayBuffer(8);
		workerPostMessage({ n: 2 }, [buffer]);
		workerPostMessage({ n: 3 }, { transfer: [buffer] });
		expect(posted).toEqual([[{ n: 1 }], [{ n: 2 }, [buffer]], [{ n: 3 }, { transfer: [buffer] }]]);
		const seen: unknown[] = [];
		class FakeErrorEvent {
			constructor(
				readonly type: string,
				readonly init: unknown,
			) {
				seen.push([type, init]);
			}
		}
		define('ErrorEvent', FakeErrorEvent);
		const error = new Error('failed');
		expect(workerErrorEvent('failed', error)).toBeInstanceOf(FakeErrorEvent);
		expect(seen).toEqual([['error', { message: 'failed', error }]]);
		define('postMessage', undefined);
		expect(() => workerPostMessage({ n: 1 })).toThrow(/post messages/);
	});
});
