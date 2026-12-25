import { describe, expect, test } from 'bun:test';
import { defineMessages, type MessageEndpoint, parseMessageJson } from './messages.ts';

describe('defineMessages', () => {
	const contract = defineMessages({
		ready: 'null',
		score: { kind: 'object', fields: { value: 'number', label: 'string' } },
		moves: { kind: 'array', items: { kind: 'object', fields: { x: 'number', y: 'number' } } },
		anything: 'json',
		flag: 'boolean',
	});

	test('validates names and schemas and exposes the contract names', () => {
		expect(contract.names).toEqual(['ready', 'score', 'moves', 'anything', 'flag']);
		expect(contract.validate('score', { value: 3, label: 'gems' })).toBe(true);
		expect(contract.validate('score', { value: 3 })).toBe(false);
		expect(contract.validate('score', { value: 3, label: 'gems', extra: 1 })).toBe(false);
		expect(contract.validate('score', { value: Number.NaN, label: 'gems' })).toBe(false);
		expect(contract.validate('unknown', null)).toBe(false);
		expect(contract.validate('__null3dBad', null)).toBe(false);
		expect(contract.validate('ready', undefined)).toBe(false);
		expect(contract.validate('ready', null)).toBe(true);
		expect(contract.validate('anything', { nested: [1, 'two', null] })).toBe(true);
		expect(contract.validate('anything', new Date())).toBe(false);
		expect(() => defineMessages({ '': 'null' })).toThrow(/empty/);
		expect(() => defineMessages({ __null3dBad: 'null' })).toThrow(/reserved/);
		expect(() => defineMessages({ bad: 'whatever' as never })).toThrow(/unknown message schema/);
		expect(() => defineMessages({ bad: { kind: 'object', fields: [] } as never })).toThrow(
			/fields map/,
		);
		const cyclic: { kind: 'object'; fields: Record<string, unknown> } = {
			kind: 'object',
			fields: {},
		};
		cyclic.fields.self = cyclic;
		expect(() => defineMessages({ bad: cyclic as never })).toThrow(/cycle/);
	});

	test('sends typed values through page and engine post methods', () => {
		const pageSent: [string, unknown][] = [];
		const page = {
			post(name: string, data?: unknown) {
				pageSent.push([name, data]);
			},
			onMessage() {
				return () => {};
			},
		};
		const sketch = contract.sketch(page);
		sketch.send('score', { value: 3, label: 'gems' });
		sketch.send('ready', null);
		expect(pageSent).toEqual([
			['score', { value: 3, label: 'gems' }],
			['ready', null],
		]);
		expect(() => sketch.send('score', { value: 3 } as never)).toThrow(/schema/);
		expect(() => sketch.send('anything', { bad: undefined } as never)).toThrow(/JSON-compatible/);
		expect(() => sketch.send('anything', { bad: Number.POSITIVE_INFINITY } as never)).toThrow(
			/JSON-compatible/,
		);
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		expect(() => sketch.send('anything', cycle as never)).toThrow(/JSON-compatible/);
		expect(() => sketch.send('score', { value: 3, label: '\uD800' } as never)).toThrow(
			/JSON-compatible/,
		);

		const engineSent: [string, unknown][] = [];
		const engine = {
			postToSketch(name: string, data?: unknown) {
				engineSent.push([name, data]);
			},
			onSketchMessage() {
				return () => {};
			},
		};
		contract.engine(engine).send('moves', [{ x: 1, y: 2 }]);
		expect(engineSent).toEqual([['moves', [{ x: 1, y: 2 }]]]);
	});

	test('filters incoming events and named handlers by schema', () => {
		const handlers = new Set<(name: string, data: unknown) => void>();
		const emit = (name: string, data: unknown) => {
			for (const handler of [...handlers]) handler(name, data);
		};
		const page = {
			post() {},
			onMessage(handler: (name: string, data: unknown) => void) {
				handlers.add(handler);
				return () => {
					handlers.delete(handler);
				};
			},
		};
		const sketch: MessageEndpoint<typeof contract.schema> = contract.sketch(page);
		const events: unknown[] = [];
		const allOff = sketch.on((event) => events.push(event));
		const scores: unknown[] = [];
		const scoreOff = sketch.on('score', (data) => scores.push(data));
		emit('score', { value: 5, label: 'gems' });
		emit('score', { value: 5 });
		emit('ready', null);
		emit('unknown', 1);
		expect(events).toEqual([
			{ name: 'score', data: { value: 5, label: 'gems' } },
			{ name: 'ready', data: null },
		]);
		expect(scores).toEqual([{ value: 5, label: 'gems' }]);
		allOff();
		scoreOff();
		emit('score', { value: 6, label: 'gems' });
		expect(events).toHaveLength(2);
		expect(scores).toHaveLength(1);
		expect(() => sketch.on('missing' as never, () => {})).toThrow(/not part/);
	});

	test('parses wire JSON strictly', () => {
		expect(parseMessageJson('{"a":[1,true,null]}')).toEqual({ a: [1, true, null] });
		expect(() => parseMessageJson('{"a":1,"a":2}')).toThrow(/duplicate/);
		expect(() => parseMessageJson('01')).toThrow(/leading zero/);
	});
});
