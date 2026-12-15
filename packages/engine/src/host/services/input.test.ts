import { afterEach, describe, expect, test } from 'bun:test';
import { FLAG_ALT, FLAG_PRIMARY, FLAG_SHIFT } from '../../shared/control.ts';
import type {
	HostCanvasLike,
	HostGamepad,
	HostInputEvent,
	HostPointerLockOptions,
	NativeHostHooks,
} from '../types.ts';
import { createNativeInputService } from './input.native.ts';
import { createWebInputService } from './input.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const saved: Record<string, PropertyDescriptor | undefined> = {};

function setGlobal(name: string, value: unknown): void {
	if (!(name in saved)) saved[name] = Object.getOwnPropertyDescriptor(GLOBALS, name);
	Object.defineProperty(GLOBALS, name, {
		value,
		writable: true,
		configurable: true,
		enumerable: true,
	});
}

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
	for (const [name, descriptor] of Object.entries(saved)) {
		if (descriptor === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, descriptor);
		delete saved[name];
	}
});

function fakeCanvas(hostToken?: number) {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	const captured: number[] = [];
	const released: number[] = [];
	const canvas: HostCanvasLike = {
		...(hostToken === undefined ? {} : { hostToken }),
		width: 300,
		height: 150,
		style: {},
		clientWidth: 300,
		clientHeight: 150,
		isConnected: true,
		getContext() {
			return null;
		},
		getBoundingClientRect() {
			return { x: 10, y: 20, width: 300, height: 150, top: 20, right: 310, bottom: 170, left: 10 };
		},
		addEventListener(type, listener) {
			let set = listeners.get(type);
			if (set === undefined) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(listener);
		},
		removeEventListener(type, listener) {
			listeners.get(type)?.delete(listener);
		},
		setAttribute() {},
		removeAttribute() {},
		getAttribute() {
			return null;
		},
		remove() {},
		setPointerCapture(id) {
			captured.push(id);
		},
		releasePointerCapture(id) {
			released.push(id);
		},
	};
	return {
		canvas,
		listeners,
		captured,
		released,
		dispatch(type: string, event: unknown) {
			for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
		},
	};
}

describe('web input service', () => {
	test('normalizes pointer, wheel and key events and releases capture', () => {
		const fake = fakeCanvas();
		const windowListeners = new Map<string, Set<(event: unknown) => void>>();
		const doc = {
			pointerLockElement: null as unknown,
			addEventListener() {},
			removeEventListener() {},
		};
		setGlobal('document', doc);
		setGlobal('window', {
			addEventListener(type: string, listener: (event: unknown) => void) {
				let set = windowListeners.get(type);
				if (set === undefined) {
					set = new Set();
					windowListeners.set(type, set);
				}
				set.add(listener);
			},
			removeEventListener(type: string, listener: (event: unknown) => void) {
				windowListeners.get(type)?.delete(listener);
			},
		});
		const input = createWebInputService();
		const events: HostInputEvent[] = [];
		const off = input.observeScene(fake.canvas, (event) => events.push(event));
		fake.dispatch('pointerdown', {
			pointerId: 5,
			pointerType: 'touch',
			isPrimary: true,
			clientX: 40,
			clientY: 70,
			movementX: 0,
			movementY: 0,
			button: 0,
			buttons: 0,
			shiftKey: true,
			ctrlKey: false,
			altKey: true,
			metaKey: false,
		});
		expect(events[0]).toMatchObject({
			kind: 'pointerdown',
			pointerId: 5,
			pointerType: 'touch',
			primary: true,
			x: 30,
			y: 50,
			modifiers: FLAG_SHIFT | FLAG_ALT,
		});
		expect(fake.captured).toEqual([5]);
		fake.dispatch('pointermove', {
			pointerId: 5,
			pointerType: 'touch',
			isPrimary: true,
			clientX: 50,
			clientY: 80,
			movementX: 10,
			movementY: 10,
			button: 0,
			buttons: 0,
		});
		expect(events[1]).toMatchObject({ kind: 'pointermove', x: 40, y: 60, movementX: 10 });
		for (const listener of windowListeners.get('pointerup') ?? [])
			listener({
				pointerId: 5,
				pointerType: 'touch',
				isPrimary: false,
				clientX: 55,
				clientY: 85,
				movementX: 5,
				movementY: 5,
				button: 0,
				buttons: 0,
			});
		expect(events[2]).toMatchObject({ kind: 'pointerup', x: 45, y: 65 });
		expect(fake.released).toEqual([5]);
		fake.dispatch('wheel', {
			deltaX: 2,
			deltaY: 3,
			deltaMode: 1,
			shiftKey: false,
			ctrlKey: false,
			altKey: false,
			metaKey: false,
		});
		expect(events[3]).toMatchObject({ kind: 'wheel', wheelDeltaX: 32, wheelDeltaY: 48 });
		for (const listener of windowListeners.get('keydown') ?? [])
			listener({ code: 'KeyA', repeat: true, target: null, shiftKey: true });
		expect(events[4]).toMatchObject({
			kind: 'keydown',
			key: 'KeyA',
			repeat: true,
			modifiers: FLAG_SHIFT,
		});
		for (const listener of windowListeners.get('keydown') ?? [])
			listener({ code: 'KeyB', repeat: false, target: { tagName: 'INPUT' } });
		expect(events).toHaveLength(5);
		off();
		expect(fake.listeners.get('pointermove')?.size ?? 0).toBe(0);
		expect(windowListeners.get('keydown')?.size ?? 0).toBe(0);
	});

	test('returns four stable gamepad slots and reports lock state', async () => {
		const fake = fakeCanvas();
		const lockDoc = {
			pointerLockElement: fake.canvas as unknown,
			addEventListener() {},
			removeEventListener() {},
		};
		setGlobal('document', lockDoc);
		setGlobal('navigator', {
			getGamepads: () => [
				{
					index: 1,
					connected: true,
					buttons: [{ pressed: true, value: 0.75 }],
					axes: [0.5, -0.25],
				},
				null,
				{
					index: 0,
					connected: false,
					buttons: [],
					axes: [],
				},
				null,
			],
		});
		const input = createWebInputService();
		expect(input.pointerLocked(fake.canvas)).toBe(true);
		const pads = input.gamepads();
		expect(pads).toHaveLength(4);
		expect(pads[1]).toMatchObject({ slot: 1, connected: true });
		expect(pads[1]?.buttons[0]).toBe(0.75);
		expect(pads[1]?.buttons).toHaveLength(17);
		expect(pads[1]?.axes.slice(0, 2)).toEqual([0.5, -0.25]);
		expect(pads[0]).toMatchObject({ slot: 0, connected: false });
		input.exitPointerLock(fake.canvas);
		lockDoc.pointerLockElement = null;
		await expect(input.requestPointerLock(fake.canvas)).rejects.toThrow(/cannot request/);
	});
});

describe('native input service', () => {
	test('forwards scene input, pointer lock and gamepad hooks with the canvas token', async () => {
		const scene: HostInputEvent[] = [];
		let unlock: (() => void) | undefined;
		let lockHandler: ((locked: boolean) => void) | undefined;
		let gamepadHandler: (() => void) | undefined;
		let exited = -1;
		const hooks: NativeHostHooks = {
			input: {
				observeScene(token: number, handler: (event: HostInputEvent) => void) {
					expect(token).toBe(7);
					scene.push({
						kind: 'pointerdown',
						pointerId: 1,
						pointerType: 'mouse',
						primary: true,
						x: 0,
						y: 0,
						movementX: 0,
						movementY: 0,
						button: 0,
						buttons: 1,
						modifiers: 0,
						wheelDeltaX: 0,
						wheelDeltaY: 0,
						key: '',
						repeat: false,
						locked: false,
					});
					handler(scene[0] as HostInputEvent);
					unlock = () => {};
					return () => {
						unlock = undefined;
					};
				},
				requestPointerLock(
					token: number,
					options: HostPointerLockOptions | undefined,
					resolve: () => void,
					reject: (error: string) => void,
				) {
					expect(token).toBe(7);
					if (options?.unadjustedMovement === true) reject('not supported');
					else resolve();
				},
				exitPointerLock(token: number) {
					exited = token;
				},
				pointerLocked() {
					return true;
				},
				observePointerLock(_token: number, handler: (locked: boolean) => void) {
					lockHandler = handler;
					return () => {
						lockHandler = undefined;
					};
				},
				gamepads(): readonly HostGamepad[] {
					return [{ slot: 2, connected: true, buttons: [1], axes: [0.25] }];
				},
				observeGamepads(_token: number, handler: () => void) {
					gamepadHandler = handler;
					return () => {
						gamepadHandler = undefined;
					};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const input = createNativeInputService();
		const canvas = fakeCanvas(7).canvas;
		const seen: HostInputEvent[] = [];
		const off = input.observeScene(canvas, (event) => seen.push(event));
		expect(seen).toEqual(scene);
		expect(unlock).toBeDefined();
		off();
		expect(unlock).toBeUndefined();
		await input.requestPointerLock(canvas);
		await expect(input.requestPointerLock(canvas, { unadjustedMovement: true })).rejects.toThrow(
			/not supported/,
		);
		expect(input.pointerLocked(canvas)).toBe(true);
		input.exitPointerLock(canvas);
		expect(exited).toBe(7);
		const locks: boolean[] = [];
		const offLock = input.observePointerLock(canvas, (locked) => locks.push(locked));
		lockHandler?.(true);
		expect(locks).toEqual([true]);
		offLock();
		expect(lockHandler).toBeUndefined();
		expect(input.gamepads()).toEqual([
			{
				slot: 2,
				connected: true,
				buttons: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
				axes: [0.25, 0, 0, 0],
			},
		]);
		let gamepadChanges = 0;
		const offPads = input.observeGamepads(canvas, () => gamepadsChanged());
		const gamepadsChanged = () => gamepadChanges++;
		gamepadHandler?.();
		expect(gamepadChanges).toBe(1);
		offPads();
		expect(gamepadHandler).toBeUndefined();
	});

	test('uses neutral defaults without the input hooks', async () => {
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const input = createNativeInputService();
		const canvas = fakeCanvas().canvas;
		const events: HostInputEvent[] = [];
		const off = input.observeScene(canvas, (event) => events.push(event));
		off();
		expect(events).toEqual([]);
		expect(input.pointerLocked(canvas)).toBe(false);
		input.exitPointerLock(canvas);
		expect(input.gamepads()).toEqual([]);
		const offPads = input.observeGamepads(canvas, () => {});
		offPads();
		const offLock = input.observePointerLock(canvas, () => {});
		offLock();
		await expect(input.requestPointerLock(canvas)).rejects.toThrow(/not supported/);
		// Avoid an unused import warning for the exported flag in this test file.
		expect(FLAG_PRIMARY).toBe(64);
	});
});
