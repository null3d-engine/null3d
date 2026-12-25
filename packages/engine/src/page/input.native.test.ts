import { describe, expect, it } from 'bun:test';
import { adoptNativeSceneCanvas, NativeCanvas } from '../host/canvas.ts';
import { createNativeInputService } from '../host/services/input.native.ts';
import { observeVisibility } from '../host/services/lifecycle.native.ts';
import type {
	HostGamepad,
	HostInputEvent,
	HostLifecycleEvent,
	NativeHostHooks,
	NativeLifecycleHooks,
} from '../host/types.ts';
import {
	controlViews,
	createControlBuffer,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_LOCK,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	FIELD_CODE,
	FIELD_FLAGS,
	FIELD_FRAME,
	FIELD_ID,
	FIELD_TYPE,
	FIELD_X,
	FIELD_Y,
	INPUT_EVENT_INTS,
	INPUT_RING_EVENTS,
	Slot,
} from '../shared/control.ts';
import { captureInput } from './input.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

describe('captureInput with the native input service', () => {
	it('starts after scene canvas adoption and writes native events and lock changes', () => {
		let sceneHandler: ((event: HostInputEvent) => void) | undefined;
		let lockHandler: ((locked: boolean) => void) | undefined;
		let lifecycleHandler: ((event: HostLifecycleEvent) => void) | undefined;
		let gamepadHandler: (() => void) | undefined;
		const pads: HostGamepad[] = [0, 1, 2, 3].map((slot) => ({
			slot,
			connected: false,
			buttons: new Array<number>(17).fill(0),
			axes: new Array<number>(4).fill(0),
		}));
		const inputHooks = {
			observeScene(_token: number, handler: (event: HostInputEvent) => void) {
				sceneHandler = handler;
				return () => {
					sceneHandler = undefined;
				};
			},
			requestPointerLock() {},
			exitPointerLock() {},
			pointerLocked: () => false,
			observePointerLock(_token: number, handler: (locked: boolean) => void) {
				lockHandler = handler;
				handler(false);
				return () => {
					lockHandler = undefined;
				};
			},
			gamepads: () => pads,
			observeGamepads(_token: number, handler: () => void) {
				gamepadHandler = handler;
				return () => {
					gamepadHandler = undefined;
				};
			},
		};
		const lifecycleHooks: NativeLifecycleHooks = {
			hidden: () => false,
			observe(handler: (event: HostLifecycleEvent) => void) {
				lifecycleHandler = handler;
				return () => {
					lifecycleHandler = undefined;
				};
			},
		};
		const hooks = { input: inputHooks, lifecycle: lifecycleHooks } as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		try {
			const scene = new NativeCanvas(() => hooks);
			const control = createControlBuffer(false);
			const views = controlViews(control);
			const capture = captureInput(scene, control, {
				input: createNativeInputService(),
				visibility: observeVisibility as (listener: (hidden: boolean) => void) => () => void,
			});
			// Adoption happens at engine creation before input starts.
			adoptNativeSceneCanvas(scene, 9_000_001);
			capture.listen(true);
			expect(sceneHandler).toBeDefined();
			expect(lockHandler).toBeDefined();
			expect(gamepadHandler).toBeDefined();
			const event = (overrides: Partial<HostInputEvent>): HostInputEvent => ({
				kind: 'pointerdown',
				pointerId: 4,
				pointerType: 'touch',
				primary: true,
				x: 12,
				y: 20,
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
				...overrides,
			});
			sceneHandler?.(event({}));
			lockHandler?.(true);
			sceneHandler?.(
				event({
					kind: 'pointermove',
					x: 0,
					y: 0,
					movementX: 7,
					movementY: -3,
					locked: true,
				}),
			);
			lifecycleHandler?.('hidden');
			lockHandler?.(false);
			sceneHandler?.(event({ kind: 'pointerup', buttons: 0 }));
			capture.listen(false);
			expect(sceneHandler).toBeUndefined();
			expect(lockHandler).toBeUndefined();
			const end = Atomics.load(views.slots, Slot.InputWrite);
			const records: string[] = [];
			for (let at = 0; at < end; at++) {
				const base = (at % INPUT_RING_EVENTS) * INPUT_EVENT_INTS;
				const x = Number((views.inputFloats[base + FIELD_X] as number).toFixed(3));
				const y = Number((views.inputFloats[base + FIELD_Y] as number).toFixed(3));
				records.push(
					`type=${views.inputInts[base + FIELD_TYPE]} x=${x} y=${y} code=${views.inputInts[base + FIELD_CODE]} id=${views.inputInts[base + FIELD_ID]} flags=${views.inputInts[base + FIELD_FLAGS]}`,
				);
			}
			expect(records[0]).toBe(`type=${EVENT_POINTER_DOWN} x=12 y=20 code=0 id=4 flags=96`);
			expect(records.some((line) => line.startsWith(`type=${EVENT_POINTER_LOCK} `))).toBe(true);
			expect(
				records.some(
					(line) =>
						line.startsWith(`type=${EVENT_POINTER_MOVE} x=7 y=-3`) && line.endsWith('flags=224'),
				),
			).toBe(true);
			expect(records.some((line) => line.startsWith(`type=${EVENT_POINTER_UP} `))).toBe(true);
		} finally {
			if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
			else GLOBALS.__null3dHost = PREVIOUS_HOST;
		}
	});

	it('tags queued host events with the presented frame after a blocked JS task', () => {
		let sceneHandler: ((event: HostInputEvent) => void) | undefined;
		let lifecycleHandler: ((event: HostLifecycleEvent) => void) | undefined;
		const lifecycleHooks: NativeLifecycleHooks = {
			hidden: () => false,
			observe(handler: (event: HostLifecycleEvent) => void) {
				lifecycleHandler = handler;
				return () => {
					lifecycleHandler = undefined;
				};
			},
		};
		const inputHooks = {
			observeScene(_token: number, handler: (event: HostInputEvent) => void) {
				sceneHandler = handler;
				return () => {
					sceneHandler = undefined;
				};
			},
			requestPointerLock() {},
			exitPointerLock() {},
			pointerLocked: () => false,
			observePointerLock() {
				return () => {};
			},
			gamepads: () =>
				[0, 1, 2, 3].map((slot) => ({
					slot,
					connected: false,
					buttons: new Array<number>(17).fill(0),
					axes: new Array<number>(4).fill(0),
				})),
			observeGamepads() {
				return () => {};
			},
		};
		const hooks = { input: inputHooks, lifecycle: lifecycleHooks } as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		try {
			const scene = new NativeCanvas(() => hooks);
			const control = createControlBuffer(true);
			const views = controlViews(control);
			const capture = captureInput(scene, control, {
				input: createNativeInputService(),
				visibility: observeVisibility as (listener: (hidden: boolean) => void) => () => void,
			});
			adoptNativeSceneCanvas(scene, 9_000_002);
			capture.listen(true);
			Atomics.store(views.slots, Slot.FramePresented, 40);
			const event = (overrides: Partial<HostInputEvent>): HostInputEvent => ({
				kind: 'pointerdown',
				pointerId: 4,
				pointerType: 'touch',
				primary: true,
				x: 12,
				y: 20,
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
				...overrides,
			});
			sceneHandler?.(event({}));
			const barrier = new SharedArrayBuffer(4);
			const barrierSlots = new Int32Array(barrier);
			const source = `onmessage = ({ data }) => {
				Atomics.store(new Int32Array(data.control), data.frameSlot, 41);
				const barrier = new Int32Array(data.barrier);
				Atomics.store(barrier, 0, 1);
				Atomics.notify(barrier, 0);
			};`;
			const worker = new Worker(URL.createObjectURL(new Blob([source])));
			worker.postMessage({ control, barrier, frameSlot: Slot.FramePresented });
			const waited = Atomics.wait(barrierSlots, 0, 0, 2000);
			expect(waited).not.toBe('timed-out');
			expect(Atomics.load(views.slots, Slot.FramePresented)).toBe(41);
			worker.terminate();
			// The host delivers the queued events after the blocked JS task returns.
			sceneHandler?.(event({ kind: 'pointermove', x: 25, y: 35 }));
			sceneHandler?.(event({ kind: 'pointerup', x: 25, y: 35, buttons: 0 }));
			capture.listen(false);
			const end = Atomics.load(views.slots, Slot.InputWrite);
			expect(end).toBeGreaterThanOrEqual(3);
			const frameAt = (index: number) =>
				views.inputInts[(index % INPUT_RING_EVENTS) * INPUT_EVENT_INTS + FIELD_FRAME] as number;
			expect(frameAt(end - 3)).toBe(40);
			expect(frameAt(end - 2)).toBe(41);
			expect(frameAt(end - 1)).toBe(41);
			expect(lifecycleHandler).toBeUndefined();
		} finally {
			if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
			else GLOBALS.__null3dHost = PREVIOUS_HOST;
		}
	});
});
