import { afterEach, describe, expect, test } from 'bun:test';
import {
	MAX_EARLY_MESSAGES,
	observeSketchMessages,
	SketchMessageRouter,
} from './sketch-messages.ts';

const stops: (() => void)[] = [];
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
});

describe('SketchMessageRouter', () => {
	test('the observer sees early messages without consuming the early-message queue', () => {
		const observed: [string, unknown][] = [];
		stops.push(observeSketchMessages((name, data) => observed.push([name, data])));
		const router = new SketchMessageRouter();
		router.deliver('first', { n: 1 });
		router.deliver('second', null);
		expect(observed).toEqual([
			['first', { n: 1 }],
			['second', null],
		]);
		const user: [string, unknown][] = [];
		router.onSketchMessage((name, data) => user.push([name, data]));
		expect(user).toEqual([
			['first', { n: 1 }],
			['second', null],
		]);
		expect(observed).toHaveLength(2);
		router.deliver('third', 3);
		expect(user.at(-1)).toEqual(['third', 3]);
		expect(observed.at(-1)).toEqual(['third', 3]);
	});

	test('the first handler drains early messages and later handlers only see live ones', () => {
		const router = new SketchMessageRouter();
		router.deliver('early', 1);
		const first: unknown[] = [];
		const second: unknown[] = [];
		router.onSketchMessage((name) => first.push(name));
		router.onSketchMessage((name) => second.push(name));
		expect(first).toEqual(['early']);
		expect(second).toEqual([]);
		router.deliver('live', 2);
		expect(first).toEqual(['early', 'live']);
		expect(second).toEqual(['live']);
	});

	test('early messages stay bounded, oldest dropped first', () => {
		const router = new SketchMessageRouter();
		for (let i = 0; i < MAX_EARLY_MESSAGES + 3; i++) router.deliver('n', i);
		const seen: unknown[] = [];
		router.onSketchMessage((_name, data) => seen.push(data));
		expect(seen).toHaveLength(MAX_EARLY_MESSAGES);
		expect(seen[0]).toBe(3);
		expect(seen.at(-1)).toBe(MAX_EARLY_MESSAGES + 2);
	});

	test('initial handlers receive messages directly and can unsubscribe', () => {
		const seen: [string, unknown][] = [];
		const router = new SketchMessageRouter((name, data) => seen.push([name, data]));
		router.deliver('a', 1);
		const early: string[] = [];
		const off = router.onSketchMessage((name) => early.push(name));
		expect(early).toEqual([]);
		router.deliver('b', 2);
		off();
		router.deliver('c', 3);
		expect(seen).toEqual([
			['a', 1],
			['b', 2],
			['c', 3],
		]);
	});

	test('reserved and engine-internal names never reach the observer', () => {
		const observed: string[] = [];
		stops.push(observeSketchMessages((name) => observed.push(name)));
		const router = new SketchMessageRouter();
		const user: string[] = [];
		router.onSketchMessage((name) => user.push(name));
		for (const name of [
			'__null3dAny',
			'null3d:feature-stats',
			'null3d:video-frame',
			'null3d:video-follow',
			'null3d:resident-wait',
		])
			router.deliver(name, null);
		router.deliver('user', null);
		expect(observed).toEqual(['user']);
		expect(user).toContain('user');
	});

	test('an observer that throws does not stop other observers or handlers', () => {
		const seen: string[] = [];
		const errors: unknown[] = [];
		const realError = console.error;
		console.error = (...args: unknown[]) => errors.push(args);
		try {
			stops.push(
				observeSketchMessages(() => {
					throw new Error('observer failed');
				}),
			);
			stops.push(observeSketchMessages((name) => seen.push(name)));
			const router = new SketchMessageRouter();
			const user: string[] = [];
			router.onSketchMessage((name) => user.push(name));
			router.deliver('ok', 1);
			expect(seen).toEqual(['ok']);
			expect(user).toEqual(['ok']);
			expect(errors).toHaveLength(1);
		} finally {
			console.error = realError;
		}
	});

	test('a non-string message name does not throw through the router or observer', () => {
		const seen: unknown[] = [];
		const stop = observeSketchMessages((name) => seen.push(name));
		const router = new SketchMessageRouter();
		const user: unknown[] = [];
		router.onSketchMessage((name) => user.push(name));
		expect(() => router.deliver(7 as unknown as string, { n: 1 })).not.toThrow();
		expect(seen).toEqual([7]);
		expect(user).toEqual([7]);
		stop();
	});

	test('an observer can unsubscribe and invalid observers are rejected', () => {
		const seen: string[] = [];
		const stop = observeSketchMessages((name) => seen.push(name));
		const router = new SketchMessageRouter();
		router.deliver('a', 1);
		stop();
		router.deliver('b', 2);
		expect(seen).toEqual(['a']);
		expect(() => observeSketchMessages(7 as never)).toThrow(/function/);
	});
});
