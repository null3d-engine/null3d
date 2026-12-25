import { describe, expect, test } from 'bun:test';
import type { HostUi } from '../types.ts';
import { MAX_PRE_READY_MESSAGES, NativeMessageBridge } from './messages.native.ts';

function fakeUi() {
	const sent: [string, string][] = [];
	const handlers = new Set<(name: string, json: string) => void>();
	let unsubscribed = 0;
	const recorded = { messageErrors: 0, messageDroppedPreStart: 0 };
	const ui = {
		sendMessage(name: string, json: string) {
			sent.push([name, json]);
		},
		onMessage(handler: (name: string, json: string) => void) {
			handlers.add(handler);
			return () => {
				handlers.delete(handler);
				unsubscribed++;
			};
		},
		recordMessageError() {
			recorded.messageErrors++;
		},
		recordDroppedPreStart(count = 1) {
			recorded.messageDroppedPreStart += count;
		},
	} as unknown as Pick<HostUi, 'sendMessage' | 'onMessage'>;
	return {
		ui,
		sent,
		recorded,
		receive(name: string, json: string) {
			for (const handler of [...handlers]) handler(name, json);
		},
		handlerCount: () => handlers.size,
		unsubscribed: () => unsubscribed,
	};
}

function fakeSketch() {
	const received: [string, unknown][] = [];
	return {
		received,
		target: {
			postToSketch(name: string, data?: unknown) {
				received.push([name, data]);
			},
		},
	};
}

describe('NativeMessageBridge', () => {
	test('forwards valid sketch messages as strict JSON and ignores engine internals', () => {
		const fake = fakeUi();
		const logs: string[] = [];
		const bridge = new NativeMessageBridge(fake.ui, (message) => logs.push(message));
		bridge.attach(3);
		bridge.fromSketch('score', { value: 5 });
		bridge.fromSketch('note', 'hé');
		bridge.fromSketch('__null3dInternal', { n: 1 });
		bridge.fromSketch('null3d:feature-stats', {});
		bridge.fromSketch('null3d:video-frame', {});
		bridge.fromSketch('null3d:video-follow', {});
		bridge.fromSketch('null3d:resident-wait', {});
		expect(fake.sent).toEqual([
			['score', '{"value":5}'],
			['note', '"hé"'],
		]);
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 0, queued: 0 });
		expect(logs).toEqual([]);
	});

	test('reports invalid sketch values and names once per key and counts errors', () => {
		const fake = fakeUi();
		const logs: string[] = [];
		const bridge = new NativeMessageBridge(fake.ui, (message) => logs.push(message));
		bridge.attach(1);
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		bridge.fromSketch('bad', undefined);
		bridge.fromSketch('bad', undefined);
		bridge.fromSketch('bad', { n: Number.NaN });
		bridge.fromSketch('', null);
		bridge.fromSketch('bad', { value: 1n });
		bridge.fromSketch('bad', cycle);
		expect(fake.sent).toEqual([]);
		expect(bridge.stats().messageErrors).toBe(6);
		expect(logs).toHaveLength(2);
		expect(logs.filter((message) => message.includes('sketch message "bad"'))).toHaveLength(1);
		expect(logs.filter((message) => message.includes('sketch message ""'))).toHaveLength(1);
	});

	test('registers its sketch observer before the engine exists and releases it on stop', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		let observer: ((name: string, data: unknown) => void) | undefined;
		let unobserved = 0;
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(5);
		bridge.observe((handler) => {
			observer = handler;
			return () => {
				observer = undefined;
				unobserved++;
			};
		});
		observer?.('early', { n: 1 });
		expect(fake.sent).toEqual([['early', '{"n":1}']]);
		bridge.attachEngine(sketch.target);
		bridge.fromHost('hi', '2');
		expect(sketch.received).toEqual([['hi', 2]]);
		bridge.stop();
		expect(observer).toBeUndefined();
		expect(unobserved).toBe(1);
		expect(fake.handlerCount()).toBe(0);
		// A new engine can observe again after a stop.
		bridge.observe((handler) => {
			observer = handler;
			return () => {
				observer = undefined;
			};
		});
		expect(fake.handlerCount()).toBe(1);
		bridge.attach(6);
		observer?.('again', { n: 3 });
		expect(fake.sent.at(-1)).toEqual(['again', '{"n":3}']);
	});

	test('buffers native messages before ready and delivers them once in order', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(4);
		bridge.fromHost('one', '{"n":1}');
		bridge.fromHost('two', '2');
		expect(sketch.received).toEqual([]);
		expect(bridge.stats().queued).toBe(2);
		let observer: ((name: string, data: unknown) => void) | undefined;
		let unobserved = 0;
		bridge.attachEngine(sketch.target, (handler) => {
			observer = handler;
			return () => {
				observer = undefined;
				unobserved++;
			};
		});
		expect(sketch.received).toEqual([
			['one', { n: 1 }],
			['two', 2],
		]);
		expect(bridge.stats().queued).toBe(0);
		expect(bridge.ready).toBe(true);
		bridge.fromHost('live', '{"ok":true}');
		expect(sketch.received.at(-1)).toEqual(['live', { ok: true }]);
		observer?.('fromSketch', { back: true });
		expect(fake.sent.at(-1)).toEqual(['fromSketch', '{"back":true}']);
		bridge.stop();
		expect(observer).toBeUndefined();
		expect(unobserved).toBe(1);
	});

	test('drops the oldest messages when the pre-ready queue overflows', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		const bridge = new NativeMessageBridge(fake.ui, undefined, 3);
		bridge.attach(1);
		for (let i = 1; i <= 5; i++) bridge.fromHost('n', String(i));
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 2, queued: 3 });
		expect(fake.recorded.messageDroppedPreStart).toBe(2);
		bridge.attachEngine(sketch.target, () => () => {});
		expect(sketch.received).toEqual([
			['n', 3],
			['n', 4],
			['n', 5],
		]);
	});

	test('default pre-ready queue holds 256 messages', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(1);
		for (let i = 0; i < MAX_PRE_READY_MESSAGES + 4; i++) bridge.fromHost('n', String(i));
		expect(bridge.stats().queued).toBe(MAX_PRE_READY_MESSAGES);
		expect(bridge.stats().messageDroppedPreStart).toBe(4);
		bridge.attachEngine(sketch.target, () => () => {});
		expect(sketch.received[0]).toEqual(['n', 4]);
		expect(sketch.received.at(-1)).toEqual(['n', MAX_PRE_READY_MESSAGES + 3]);
	});

	test('clears the queue on detach, stop, clear and reattach without replaying it', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(2);
		bridge.fromHost('a', '1');
		bridge.detach();
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 1, queued: 0 });
		expect(bridge.token).toBe(0);
		bridge.fromHost('late', '2');
		expect(bridge.stats().messageDroppedPreStart).toBe(2);
		bridge.attach(3);
		bridge.fromHost('b', '3');
		bridge.clearQueue();
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 3, queued: 0 });
		bridge.attachEngine(sketch.target, () => () => {});
		expect(sketch.received).toEqual([]);
		bridge.fromHost('now', '4');
		expect(sketch.received).toEqual([['now', 4]]);
		bridge.stop();
		expect(bridge.ready).toBe(false);
		bridge.fromHost('after-stop', '5');
		expect(bridge.stats().messageDroppedPreStart).toBe(4);
		bridge.attach(4);
		bridge.fromHost('new', '6');
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 4, queued: 1 });
	});

	test('drops malformed native JSON and reserved names without delivery', () => {
		const fake = fakeUi();
		const logs: string[] = [];
		const bridge = new NativeMessageBridge(fake.ui, (message) => logs.push(message));
		bridge.attach(1);
		expect(bridge.fromHost('bad', '{"a":1,"a":2}')).toBe(false);
		expect(bridge.fromHost('bad', '01')).toBe(false);
		expect(bridge.fromHost('__null3dX', 'null')).toBe(false);
		expect(bridge.fromHost('bad', 'null')).toBe(true);
		expect(bridge.stats()).toEqual({ messageErrors: 3, messageDroppedPreStart: 0, queued: 1 });
		expect(logs).toHaveLength(2);
	});

	test('dispose unsubscribes the UI and sketch observers and rejects later attachments', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		let observer: ((name: string, data: unknown) => void) | undefined;
		let unobserved = 0;
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(1);
		bridge.attachEngine(sketch.target, (handler) => {
			observer = handler;
			return () => {
				observer = undefined;
				unobserved++;
			};
		});
		bridge.dispose();
		expect(fake.unsubscribed()).toBe(1);
		expect(fake.handlerCount()).toBe(0);
		expect(observer).toBeUndefined();
		expect(unobserved).toBe(1);
		expect(bridge.ready).toBe(false);
		expect(() => bridge.attach(2)).toThrow(/disposed/);
		expect(() => bridge.attachEngine(fakeSketch().target, () => () => {})).toThrow(/disposed/);
	});

	test('counts runtime non-string names as sketch errors instead of throwing', () => {
		const fake = fakeUi();
		const logs: string[] = [];
		const bridge = new NativeMessageBridge(fake.ui, (message) => logs.push(message));
		bridge.attach(1);
		expect(() => bridge.fromSketch(42 as unknown as string, null)).not.toThrow();
		expect(fake.sent).toEqual([]);
		expect(bridge.stats().messageErrors).toBe(1);
		expect(logs[0]).toContain('sketch message "42"');
	});

	test('late malformed native messages count as pre-start drops after detach', () => {
		const fake = fakeUi();
		const logs: string[] = [];
		const bridge = new NativeMessageBridge(fake.ui, (message) => logs.push(message));
		bridge.attach(2);
		bridge.detach();
		expect(bridge.fromHost('bad', '{"a":1,"a":2}')).toBe(false);
		expect(bridge.stats()).toEqual({ messageErrors: 0, messageDroppedPreStart: 1, queued: 0 });
		expect(logs).toEqual([]);
	});
	test('attaching the same active view token keeps its queued messages', () => {
		const fake = fakeUi();
		const sketch = fakeSketch();
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(9);
		bridge.fromHost('early', '1');
		bridge.attach(9);
		expect(bridge.stats().queued).toBe(1);
		expect(bridge.stats().messageDroppedPreStart).toBe(0);
		bridge.attachEngine(sketch.target, () => () => {});
		expect(sketch.received).toEqual([['early', 1]]);
	});
	test('counts sketch messages dropped while no view is attached', () => {
		const fake = fakeUi();
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(4);
		bridge.detach();
		bridge.fromSketch('late', { n: 1 });
		expect(fake.sent).toEqual([]);
		expect(bridge.stats().messageDroppedPreStart).toBe(1);
	});
	test('stops and unsubscribes when the sketch target reports its stop', () => {
		const fake = fakeUi();
		let stopTarget: (() => void) | undefined;
		let unobserved = 0;
		const bridge = new NativeMessageBridge(fake.ui);
		bridge.attach(1);
		bridge.attachEngine(
			{
				postToSketch() {},
				onStop(handler: () => void) {
					stopTarget = handler;
					return () => {
						stopTarget = undefined;
					};
				},
			},
			() => () => {
				unobserved++;
			},
		);
		expect(bridge.ready).toBe(true);
		stopTarget?.();
		expect(bridge.ready).toBe(false);
		expect(unobserved).toBe(1);
		expect(fake.handlerCount()).toBe(0);
		bridge.attachEngine(fakeSketch().target, () => () => {});
		expect(fake.handlerCount()).toBe(1);
	});
});
