import { describe, expect, it } from 'bun:test';
import { cloneValue, HostBlob, HostImageBitmap } from './helpers.ts';
import { createNativeHost, installWorkerScope, type NativeWorkerScope } from './index.ts';
import { LocalMessagePort, postTunnelMessage } from './messages.ts';
import type { HostMessageChannelLike, NativeHostHooks } from './types.ts';

interface Post {
	readonly data: unknown;
	readonly transfer: unknown[] | undefined;
}

interface WorkerTarget extends Record<string, unknown> {
	self: WorkerTarget;
	onmessage: ((event: { data?: unknown }) => void) | null;
	postMessage(message: unknown, transfer?: unknown): void;
	addEventListener(
		type: string,
		listener: (event: { data?: unknown }) => void,
		options?: unknown,
	): void;
	removeEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
	MessageChannel: new () => HostMessageChannelLike;
}

interface Bridge {
	readonly target: WorkerTarget;
	readonly scope: NativeWorkerScope;
	readonly mainPosts: Post[];
	readonly workerPosts: Post[];
	readonly terminated: number[];
	readonly mainMicrotasks: (() => void)[];
	readonly workerMicrotasks: (() => void)[];
	mainHandler(): ((data: unknown) => void) | undefined;
	workerHandler(): ((data: unknown) => void) | undefined;
	restore(): void;
	flush(): void;
}

function bridge(setMessageClasses?: NativeHostHooks['setMessageClasses']): Bridge {
	const mainPosts: Post[] = [];
	const workerPosts: Post[] = [];
	const terminated: number[] = [];
	const mainMicrotasks: (() => void)[] = [];
	const workerMicrotasks: (() => void)[] = [];
	let mainOnMessage: ((data: unknown) => void) | undefined;
	let workerOnMessage: ((data: unknown) => void) | undefined;
	const mainHooks = {
		setMessageClasses,
		startWorker(_key: string, onMessage: (data: unknown) => void) {
			mainOnMessage = onMessage;
			return 7;
		},
		postToWorker(_id: number, data: unknown, transfer?: unknown[]) {
			mainPosts.push({ data: cloneValue(data), transfer });
			workerOnMessage?.(cloneValue(data));
		},
		terminateWorker(id: number) {
			terminated.push(id);
		},
		queueMicrotask(callback: () => void) {
			mainMicrotasks.push(callback);
		},
		deviceFacts: () => ({
			userAgent: 'test',
			hardwareConcurrency: 1,
			devicePixelRatio: 1,
			screenWidth: 300,
			screenHeight: 150,
			locationHref: 'https://appassets.androidplatform.net/',
			crossOriginIsolated: true,
		}),
	} as unknown as NativeHostHooks;
	const workerHooks = {
		setMessageClasses,
		postToMain(data: unknown, transfer?: unknown[]) {
			workerPosts.push({ data: cloneValue(data), transfer });
			mainOnMessage?.(cloneValue(data));
		},
		setWorkerMessageHandler(handler: (data: unknown) => void) {
			workerOnMessage = handler;
		},
		queueMicrotask(callback: () => void) {
			workerMicrotasks.push(callback);
		},
	} as unknown as NativeHostHooks;
	const globals = globalThis as Record<string, unknown>;
	const previousHost = globals.__null3dHost;
	globals.__null3dHost = mainHooks;
	const target = {} as WorkerTarget;
	const scope = installWorkerScope(workerHooks, target);
	return {
		target,
		scope,
		mainPosts,
		workerPosts,
		terminated,
		mainMicrotasks,
		workerMicrotasks,
		mainHandler: () => mainOnMessage,
		workerHandler: () => workerOnMessage,
		restore() {
			if (previousHost === undefined) Reflect.deleteProperty(globals, '__null3dHost');
			else globals.__null3dHost = previousHost;
		},
		flush() {
			while (mainMicrotasks.length > 0) (mainMicrotasks.shift() as () => void)();
			while (workerMicrotasks.length > 0) (workerMicrotasks.shift() as () => void)();
		},
	};
}

describe('native worker scope', () => {
	it('installs self, postMessage and message handlers with queued early messages', () => {
		const b = bridge();
		try {
			expect(b.target.self).toBe(b.target);
			expect(typeof b.target.postMessage).toBe('function');
			expect(typeof b.target.addEventListener).toBe('function');
			expect(typeof b.target.removeEventListener).toBe('function');
			const received: unknown[] = [];
			const handler = (event: { data?: unknown }) => received.push(event.data);
			b.workerHandler()?.('early');
			b.target.onmessage = handler;
			expect(received).toEqual(['early']);

			const listenerEvents: unknown[] = [];
			const listener = (event: { data?: unknown }) => listenerEvents.push(event.data);
			b.target.addEventListener('message', listener);
			b.workerHandler()?.('later');
			expect(received).toEqual(['early', 'later']);
			expect(listenerEvents).toEqual(['later']);
			b.target.removeEventListener('message', listener);
			b.workerHandler()?.('after');
			expect(listenerEvents).toEqual(['later']);
			expect(received).toEqual(['early', 'later', 'after']);

			b.target.self.onmessage = handler;
			expect(b.target.onmessage).toBe(handler);
			b.target.onmessage = null;
			b.workerHandler()?.('listener');
			expect(received).toEqual(['early', 'later', 'after']);
			expect(listenerEvents).toEqual(['later']);
			expect(() => b.target.addEventListener('message', 42 as never)).toThrow(TypeError);
		} finally {
			b.restore();
		}
	});

	it('posts both transfer forms to the main thread', () => {
		const b = bridge();
		try {
			const buffer = new ArrayBuffer(4);
			const flexible: { postMessage(message: unknown, options?: unknown): void } =
				b.target as never;
			b.target.postMessage = b.target.postMessage as never;
			flexible.postMessage('plain');
			expect(b.workerPosts.at(-1)).toEqual({ data: 'plain', transfer: undefined });
			flexible.postMessage({ a: 1 }, { transfer: [buffer] });
			expect(b.workerPosts.at(-1)).toEqual({ data: { a: 1 }, transfer: [buffer] });
			const second = new ArrayBuffer(2);
			flexible.postMessage({ b: 2 }, [second]);
			expect(b.workerPosts.at(-1)).toEqual({ data: { b: 2 }, transfer: [second] });
			flexible.postMessage({ c: 3 }, {});
			expect(b.workerPosts.at(-1)).toEqual({ data: { c: 3 }, transfer: undefined });
			expect(() => (b.target.postMessage as (...args: unknown[]) => void)('x', 4)).toThrow(
				TypeError,
			);
		} finally {
			b.restore();
		}
	});

	it('fails clearly without worker host hooks', () => {
		expect(() => installWorkerScope({} as NativeHostHooks, {})).toThrow(/worker hooks/);
	});

	it('exchanges ordinary messages with a main-thread worker', () => {
		const b = bridge();
		try {
			const host = createNativeHost();
			const worker = host.createWorker('worker.js?worker=test');
			const mainReceived: unknown[] = [];
			const workerReceived: unknown[] = [];
			worker.onmessage = (event) => mainReceived.push(event.data);
			b.target.onmessage = (event) => {
				workerReceived.push(event.data);
				b.target.postMessage({ reply: event.data }, { transfer: [new ArrayBuffer(1)] });
			};
			worker.postMessage('hello');
			expect(workerReceived).toEqual(['hello']);
			expect(mainReceived).toEqual([{ reply: 'hello' }]);
			expect(b.mainPosts.at(-1)?.data).toBe('hello');
			expect(b.mainPosts.at(-1)?.transfer).toBeUndefined();
			expect(b.workerPosts.at(-1)?.transfer).toHaveLength(1);
			const buffer = new ArrayBuffer(2);
			worker.postMessage({ value: 1 }, { transfer: [buffer] });
			expect(mainPostsLast(b, 0)).toEqual({ data: { value: 1 }, transfer: [buffer] });
			worker.terminate();
			expect(b.terminated).toEqual([7]);
		} finally {
			b.restore();
		}
	});
});

function mainPostsLast(b: Bridge, offset = 0): Post | undefined {
	return b.mainPosts[b.mainPosts.length - 1 - offset];
}

describe('native MessagePort tunnel', () => {
	it('transfers a port from main to a worker and routes messages both ways', () => {
		const b = bridge();
		try {
			const host = createNativeHost();
			const worker = host.createWorker('worker.js?worker=gltf');
			const channel = host.createMessageChannel();
			const mainPort = channel.port2;
			const mainReceived: unknown[] = [];
			const workerReceived: unknown[] = [];
			let workerPort: LocalMessagePort | undefined;
			mainPort.onmessage = (event) => mainReceived.push(event.data);
			b.target.onmessage = (event) => {
				const data = event.data as { type?: string; port?: LocalMessagePort } | undefined;
				if (data?.type !== 'gltf-port' || data.port === undefined) return;
				workerPort = data.port;
				expect(workerPort).toBeInstanceOf(LocalMessagePort);
				workerPort.onmessage = (message) => workerReceived.push(message.data);
				workerPort.postMessage({ ack: 1 });
			};

			expect(channel.port1).toBeInstanceOf(LocalMessagePort);
			worker.postMessage({ type: 'gltf-port', port: channel.port1 }, [channel.port1]);
			const transferred = b.mainPosts.at(-1);
			expect(transferred?.transfer).toBeUndefined();
			expect(transferred?.data).toEqual({
				__null3dHostTunnel: 1,
				kind: 'message',
				data: {
					type: 'gltf-port',
					port: { __null3dHostPort: (channel.port1 as LocalMessagePort).id },
				},
				ports: [
					{
						id: (channel.port1 as LocalMessagePort).id,
						peerId: (mainPort as LocalMessagePort).id,
					},
				],
			});
			expect(mainReceived).toEqual([{ ack: 1 }]);
			expect(workerPort).toBeInstanceOf(LocalMessagePort);

			const buffer = new ArrayBuffer(4);
			mainPort.postMessage({ ask: 1 }, [buffer]);
			expect(workerReceived).toEqual([{ ask: 1 }]);
			expect(b.mainPosts.at(-1)?.transfer).toEqual([buffer]);
			expect((b.mainPosts.at(-1)?.data as { kind?: string })?.kind).toBe('port');

			const optionsBuffer = new ArrayBuffer(2);
			mainPort.postMessage({ ask: 2 }, { transfer: [optionsBuffer] });
			expect(workerReceived).toEqual([{ ask: 1 }, { ask: 2 }]);
			expect(b.mainPosts.at(-1)?.transfer).toEqual([optionsBuffer]);

			workerPort?.postMessage({ fromWorker: true });
			expect(mainReceived).toEqual([{ ack: 1 }, { fromWorker: true }]);

			worker.terminate();
			expect(b.terminated).toEqual([7]);
		} finally {
			b.restore();
		}
	});

	it('transfers a port from a worker to main and routes messages both ways', () => {
		const b = bridge();
		try {
			const host = createNativeHost();
			const worker = host.createWorker('worker.js?worker=task');
			const mainReceived: unknown[] = [];
			const workerReceived: unknown[] = [];
			let mainPort: LocalMessagePort | undefined;
			worker.onmessage = (event) => {
				const data = event.data as { type?: string; port?: LocalMessagePort };
				if (data.type !== 'from-worker' || data.port === undefined) return;
				mainPort = data.port;
				expect(mainPort).toBeInstanceOf(LocalMessagePort);
				mainPort.onmessage = (message) => mainReceived.push(message.data);
				mainPort.postMessage('from-main');
			};
			const workerChannel = new b.target.MessageChannel();
			const workerPeer = workerChannel.port2 as LocalMessagePort;
			workerPeer.onmessage = (message) => workerReceived.push(message.data);
			b.target.postMessage({ type: 'from-worker', port: workerChannel.port1 }, [
				workerChannel.port1,
			]);
			expect(mainPort).toBeInstanceOf(LocalMessagePort);
			expect(workerReceived).toEqual(['from-main']);
			mainPort?.postMessage('from-main-port');
			expect(workerReceived).toEqual(['from-main', 'from-main-port']);
			workerPeer.postMessage('from-worker-peer');
			expect(mainReceived).toEqual(['from-worker-peer']);
		} finally {
			b.restore();
		}
	});

	it('rejects a transferred port that appears twice and missing port descriptors', () => {
		const b = bridge();
		try {
			const host = createNativeHost();
			const worker = host.createWorker('worker.js?worker=check');
			const channel = host.createMessageChannel();
			expect(() =>
				worker.postMessage({ port: channel.port1 }, [channel.port1, channel.port1]),
			).toThrow(/only once/);
			// A malformed tunnel message throws from the host callback, as a structured clone failure would.
			expect(() =>
				b.workerHandler()?.({
					__null3dHostTunnel: 1,
					kind: 'message',
					data: { port: { __null3dHostPort: 'missing' } },
					ports: [],
				}),
			).toThrow(/missing/);
		} finally {
			b.restore();
		}
	});
});

describe('what a message carries, as in Chrome 159', () => {
	class Box {
		constructor(readonly item: unknown) {}
	}
	const picture = () => new HostImageBitmap(2, 1, new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]));
	const withProto = (item: unknown) =>
		Object.defineProperty({ a: 1 } as Record<string, unknown>, '__proto__', {
			value: item,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	/** Sends a message from the worker and gives what the main thread hears. */
	const receive = (message: unknown, transfer?: unknown[]): unknown => {
		const b = bridge();
		try {
			const heard: unknown[] = [];
			createNativeHost().createWorker('worker.js?worker=carry').onmessage = (event) =>
				heard.push(event.data);
			b.target.postMessage(message, transfer);
			expect(heard).toHaveLength(1);
			return heard[0];
		} finally {
			b.restore();
		}
	};
	const port = () => createNativeHost().createMessageChannel().port1 as LocalMessagePort;
	/** The value of an own field, also of one named `__proto__`. */
	const field = (value: unknown, key: string) =>
		Object.getOwnPropertyDescriptor(value as object, key)?.value;
	const places: [string, (item: unknown) => unknown, (got: unknown) => unknown][] = [
		['a class instance', (item) => new Box(item), (got) => field(got, 'item')],
		['a field named __proto__', withProto, (got) => field(got, '__proto__')],
		[
			'the cause of an error',
			(item) => new TypeError('bad', { cause: item }),
			(got) => field(got, 'cause'),
		],
		[
			'an extra field of a list',
			(item) => Object.assign([1], { extra: item }),
			(got) => field(got, 'extra'),
		],
	];
	for (const [place, wrap, unwrap] of places) {
		it(`moves a picture in ${place}`, () => {
			const image = picture();
			const got = unwrap(receive(wrap(image), [image]));
			expect(got).toBeInstanceOf(HostImageBitmap);
			expect((got as HostImageBitmap).data).toEqual(picture().data);
			expect(image.isClosed).toBe(true);
		});
		it(`moves a port in ${place}`, () => {
			const one = port();
			expect(unwrap(receive(wrap(one), [one]))).toBeInstanceOf(LocalMessagePort);
		});
		it(`copies a picture in ${place} that is not in the transfer list`, () => {
			const image = picture();
			const listed = picture();
			for (const got of [
				unwrap(receive(wrap(image))),
				unwrap(field(receive({ listed, value: wrap(image) }, [listed]), 'value')),
			]) {
				expect(got).toBeInstanceOf(HostImageBitmap);
				expect((got as HostImageBitmap).data).toEqual(image.data);
				expect((got as HostImageBitmap).data).not.toBe(image.data);
			}
			expect(image.isClosed).toBe(false);
		});
	}

	it('gives a class instance as a plain object, and the kind of an error', () => {
		const image = picture();
		const got = receive([new Box(image), new TypeError('bad', { cause: image })], [image]);
		const [box, error] = got as [object, Error];
		expect(Object.getPrototypeOf(box)).toBe(Object.prototype);
		expect(error).toBeInstanceOf(TypeError);
		expect(error.message).toBe('bad');
		expect(field(box, 'item')).toBe(error.cause);
	});

	it('keeps a blob beside a picture', () => {
		const image = picture();
		const got = receive({ image, blob: new HostBlob(['rock']) }, [image]);
		expect(field(got, 'blob')).toBeInstanceOf(HostBlob);
	});

	it('keeps an object that the message holds twice', () => {
		const image = picture();
		const box = new Box(1);
		const got = receive({ image, first: box, second: box }, [image]) as Record<string, unknown>;
		expect(got.first).toBe(got.second);
	});

	const closed = picture();
	closed.close();
	const refused: [string, unknown][] = [
		['a function', () => 1],
		['a symbol', Symbol('s')],
		['a promise', Promise.resolve()],
		['a promise with a field', Object.assign(Promise.resolve(), { m: {} })],
		['a weak map with a field', Object.assign(new WeakMap(), { m: {} })],
		['a closed picture', closed],
		['a port outside the transfer list', port()],
	];
	for (const [name, value] of refused)
		it(`refuses a message with ${name}, and moves nothing then`, () => {
			expect(() => receive({ value })).toThrow();
			const b = bridge();
			try {
				const image = picture();
				const channel = createNativeHost().createMessageChannel();
				const one = channel.port1 as LocalMessagePort;
				expect(() => b.target.postMessage({ image, one, value }, [image, one])).toThrow();
				expect(image.isClosed).toBe(false);
				const heard: unknown[] = [];
				channel.port2.onmessage = (event) => heard.push(event.data);
				one.postMessage('works');
				b.flush();
				expect(heard).toEqual(['works']);
			} finally {
				b.restore();
			}
		});

	it('drops the other port of a channel from its list when the message is refused', () => {
		const known = new Set<LocalMessagePort>();
		const connection = {
			post: () => {
				expect(known.size).toBe(1);
				throw new Error('refused');
			},
			register: (item: LocalMessagePort) => known.add(item),
			forget: (item: LocalMessagePort) => known.delete(item),
		};
		const one = port();
		expect(() => postTunnelMessage(one, [one], connection)).toThrow('refused');
		expect(known.size).toBe(0);
	});

	it('refuses a port that moved before, and leaves the other ports of the list', () => {
		const used = port();
		receive(0, [used]);
		const image = picture();
		const good = port();
		expect(() => receive(0, [image, good, used])).toThrow(/already been transferred/);
		expect(image.isClosed).toBe(false);
		expect(receive(good, [good])).toBeInstanceOf(LocalMessagePort);
	});

	it('copies an error by its standard kind, with its text', () => {
		class PageError extends Error {
			constructor(message: string) {
				super(`B: ${message}`);
				this.name = 'PageError';
			}
		}
		const image = picture();
		const errors = [
			new AggregateError([1], 'agg', { cause: 'why' }),
			Object.assign(new PageError('x'), { cause: 'why' }),
			new RangeError('far', { cause: 'why' }),
		];
		const got = field(receive({ image, errors }, [image]), 'errors') as Error[];
		expect(got.map((error) => [error.message, error.cause])).toEqual([
			['agg', 'why'],
			['B: x', 'why'],
			['far', 'why'],
		]);
		expect(got[2]).toBeInstanceOf(RangeError);
	});

	it('keeps a boxed number, without the fields that it was given', () => {
		const image = picture();
		const got = receive({ image, boxed: Object.assign(new Number(7), { m: {} }) }, [image]);
		expect(field(got, 'boxed')).toEqual(new Number(7));
	});

	it('names the same classes for messages in the page and in a worker', () => {
		const named: unknown[][] = [];
		const b = bridge((...classes) => named.push(classes));
		try {
			createNativeHost().createWorker('worker.js?worker=classes');
		} finally {
			b.restore();
		}
		expect(named).toHaveLength(2);
		expect(named[0]).toEqual(named[1]);
	});

	it('leaves an object that only looks like a marker', () => {
		const image = picture();
		const looks = [
			{ __null3dHostPort: 'x', other: 1 },
			{ __null3dHostBitmap: 'x', other: 1 },
		];
		expect(field(receive({ image, looks }, [image]), 'looks')).toEqual(looks);
	});
});

describe('native ImageBitmap tunnel', () => {
	it('receives byte arrays beside a picture without a list of their elements', () => {
		const b = bridge();
		const list = Object.keys;
		const listed: object[] = [];
		try {
			const worker = createNativeHost().createWorker('worker.js?worker=model');
			const heard: unknown[] = [];
			worker.onmessage = (event) => heard.push(event.data);
			const image = new HostImageBitmap(1, 1, new Uint8ClampedArray([1, 2, 3, 4]), 'rgba8');
			const mesh = { heights: new Uint16Array([1, 2, 3]), bytes: new Uint8Array(4) };
			Object.keys = (value: object) => {
				if (ArrayBuffer.isView(value)) listed.push(value);
				return list(value);
			};
			b.target.postMessage({ image, mesh }, [image]);
			expect(heard).toHaveLength(1);
			const got = heard[0] as { image: HostImageBitmap; mesh: typeof mesh };
			expect(got.image).toBeInstanceOf(HostImageBitmap);
			expect(got.mesh).toEqual(mesh);
			expect(listed).toEqual([]);
		} finally {
			Object.keys = list;
			b.restore();
		}
	});

	it('transfers ImageBitmap pixels through a MessagePort tunnel', () => {
		const b = bridge();
		try {
			const host = createNativeHost();
			const worker = host.createWorker('worker.js?worker=gltf');
			const channel = host.createMessageChannel();
			const mainPort = channel.port2;
			const received: unknown[] = [];
			mainPort.onmessage = (event) => received.push(event.data);
			b.target.onmessage = (event) => {
				const data = event.data as { type?: string; port?: LocalMessagePort } | undefined;
				if (data?.type !== 'image-port' || data.port === undefined) return;
				const port = data.port;
				const image = new HostImageBitmap(
					2,
					1,
					new Uint8ClampedArray([9, 8, 7, 6, 5, 4, 3, 2]),
					'bgra8',
				);
				port.postMessage({ image, label: 'image' }, [image]);
				expect(image.isClosed).toBe(true);
			};
			worker.postMessage({ type: 'image-port', port: channel.port1 }, [channel.port1]);
			expect(received).toHaveLength(1);
			const payload = received[0] as { image: HostImageBitmap; label: string };
			expect(payload.label).toBe('image');
			expect(payload.image).toBeInstanceOf(HostImageBitmap);
			expect(payload.image.width).toBe(2);
			expect(payload.image.height).toBe(1);
			expect(payload.image.format).toBe('bgra8');
			expect([...(payload.image.data as Uint8ClampedArray)]).toEqual([9, 8, 7, 6, 5, 4, 3, 2]);
			const sent = b.workerPosts.at(-1) as Post;
			expect(sent.transfer).toHaveLength(1);
			expect(sent.transfer?.[0]).toBeInstanceOf(ArrayBuffer);
			const envelope = sent.data as {
				__null3dHostTunnel?: number;
				bitmaps?: { id: string; width: number; format: string }[];
			};
			expect(envelope.__null3dHostTunnel).toBe(1);
			expect(envelope.bitmaps?.[0]?.width).toBe(2);
			expect(envelope.bitmaps?.[0]?.format).toBe('bgra8');
		} finally {
			b.restore();
		}
	});
});
