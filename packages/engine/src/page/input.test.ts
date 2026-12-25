import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { HostCanvasLike, HostCanvasRectLike } from '../host/types';
import {
	controlViews,
	createControlBuffer,
	EVENT_GAMEPAD_AXIS,
	EVENT_GAMEPAD_BUTTON,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_LOCK,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_WHEEL,
	FIELD_BUTTONS,
	FIELD_CODE,
	FIELD_FLAGS,
	FIELD_FRAME,
	FIELD_ID,
	FIELD_TYPE,
	FIELD_X,
	FIELD_Y,
	FLAG_CONTROL,
	FLAG_LOCKED,
	FLAG_PRIMARY,
	FLAG_SHIFT,
	FLAG_TOUCH,
	INPUT_EVENT_INTS,
	INPUT_RING_EVENTS,
	Slot,
} from '../shared/control';
import { KEY_CODES } from '../shared/key-codes';

type Listener = (event: unknown) => void;

class FakeTarget {
	readonly listeners = new Map<string, Set<Listener>>();

	addEventListener(type: string, listener: Listener): void {
		let set = this.listeners.get(type);
		if (set === undefined) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: Listener): void {
		this.listeners.get(type)?.delete(listener);
	}

	dispatch(type: string, event: unknown = {}): void {
		for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
	}
}

class FakeDocument extends FakeTarget {
	hidden = false;
	visibilityState = 'visible';
	pointerLockElement: unknown = null;
	hasFocus(): boolean {
		return true;
	}
}

class FakeWindow extends FakeTarget {
	innerWidth = 800;
	innerHeight = 600;
}

class FakeCanvas extends FakeTarget {
	width = 300;
	height = 150;
	readonly style = {};
	readonly clientWidth = 300;
	readonly clientHeight = 150;
	readonly isConnected = true;
	readonly captured: number[] = [];
	readonly releasedCaptures: number[] = [];

	getBoundingClientRect(): HostCanvasRectLike {
		return { x: 10, y: 20, width: 300, height: 150, top: 20, right: 310, bottom: 170, left: 10 };
	}

	getContext(): null {
		return null;
	}

	setAttribute(): void {}
	removeAttribute(): void {}
	getAttribute(): string | null {
		return null;
	}
	remove(): void {}
	setPointerCapture(pointerId: number): void {
		this.captured.push(pointerId);
	}
	releasePointerCapture(pointerId: number): void {
		this.releasedCaptures.push(pointerId);
	}
}

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const document = new FakeDocument();
const window = new FakeWindow();
const saved = new Map<string, PropertyDescriptor | undefined>();
function setGlobal(name: string, value: unknown): void {
	if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, {
		value,
		writable: true,
		configurable: true,
		enumerable: true,
	});
}
const frames: FrameRequestCallback[] = [];
let pads: unknown[] = [];
setGlobal('document', document);
setGlobal('window', window);
setGlobal('navigator', { getGamepads: () => pads });
setGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
	frames.push(callback);
	return frames.length;
});
setGlobal('cancelAnimationFrame', () => {
	frames.length = 0;
});

const { captureInput } = await import('./input');

afterAll(() => {
	for (const [name, descriptor] of saved) {
		if (descriptor === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, descriptor);
	}
});

beforeEach(() => {
	document.hidden = false;
	document.visibilityState = 'visible';
	document.pointerLockElement = null;
	pads = [];
	frames.length = 0;
});

afterEach(() => {
	document.hidden = false;
	document.visibilityState = 'visible';
	document.pointerLockElement = null;
	document.dispatch('visibilitychange');
	document.dispatch('pointerlockchange');
});

function ringSetup() {
	const control = createControlBuffer(false);
	const views = controlViews(control);
	let taken = 0;
	const records = () => {
		const end = Atomics.load(views.slots, Slot.InputWrite);
		Atomics.store(views.slots, Slot.InputRead, end);
		const out: string[] = [];
		for (; taken < end; taken++) {
			const base = (taken % INPUT_RING_EVENTS) * INPUT_EVENT_INTS;
			const type = views.inputInts[base + FIELD_TYPE] as number;
			const code = views.inputInts[base + FIELD_CODE] as number;
			const id = views.inputInts[base + FIELD_ID] as number;
			const buttons = views.inputInts[base + FIELD_BUTTONS] as number;
			const flags = views.inputInts[base + FIELD_FLAGS] as number;
			const x = Number((views.inputFloats[base + FIELD_X] as number).toFixed(3));
			const y = Number((views.inputFloats[base + FIELD_Y] as number).toFixed(3));
			out.push(`type=${type} x=${x} y=${y} code=${code} id=${id} b=${buttons} f=${flags}`);
		}
		return out;
	};
	return { control, views, records };
}

function pointerEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		pointerId: 5,
		pointerType: 'touch',
		isPrimary: true,
		clientX: 10,
		clientY: 20,
		movementX: 0,
		movementY: 0,
		button: 0,
		buttons: 1,
		shiftKey: false,
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		target: null,
		...overrides,
	};
}

function keyEvent(code: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		code,
		repeat: false,
		target: null,
		shiftKey: false,
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		...overrides,
	};
}

describe('captureInput on host input services', () => {
	it('writes pointer, wheel and key records from normalized host events', () => {
		const canvas = new FakeCanvas();
		const { control, records } = ringSetup();
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		canvas.dispatch(
			'pointerdown',
			pointerEvent({ clientX: 40, clientY: 70, shiftKey: true, buttons: 1 }),
		);
		canvas.dispatch(
			'pointermove',
			pointerEvent({ clientX: 50, clientY: 80, movementX: 10, movementY: 10, shiftKey: true }),
		);
		window.dispatch(
			'pointerup',
			pointerEvent({ clientX: 55, clientY: 85, isPrimary: false, buttons: 0 }),
		);
		canvas.dispatch('wheel', {
			deltaX: 2,
			deltaY: 3,
			deltaMode: 1,
			shiftKey: false,
			ctrlKey: false,
			altKey: false,
			metaKey: false,
		});
		const keyA = KEY_CODES.indexOf('KeyA');
		window.dispatch('keydown', keyEvent('KeyA', { ctrlKey: true }));
		// A repeated key-down is ignored once the key is held.
		window.dispatch('keydown', keyEvent('KeyA', { ctrlKey: true, repeat: true }));
		window.dispatch('keyup', keyEvent('KeyA', { ctrlKey: true }));
		capture.listen(false);
		const touchPrimary = FLAG_TOUCH | FLAG_PRIMARY;
		expect(records()).toEqual([
			`type=${EVENT_POINTER_DOWN} x=30 y=50 code=0 id=5 b=1 f=${FLAG_SHIFT | touchPrimary}`,
			`type=${EVENT_POINTER_MOVE} x=40 y=60 code=0 id=5 b=1 f=${FLAG_SHIFT | touchPrimary}`,
			`type=${EVENT_POINTER_UP} x=45 y=65 code=0 id=5 b=0 f=${FLAG_TOUCH}`,
			`type=${EVENT_WHEEL} x=32 y=48 code=0 id=0 b=0 f=0`,
			`type=${EVENT_KEY_DOWN} x=0 y=0 code=${keyA} id=0 b=0 f=${FLAG_CONTROL}`,
			`type=${EVENT_KEY_UP} x=0 y=0 code=${keyA} id=0 b=0 f=${FLAG_CONTROL}`,
		]);
		expect(canvas.captured).toEqual([5]);
		expect(canvas.releasedCaptures).toEqual([5]);
	});

	it('tags each record with the presented frame when the event is written', () => {
		const canvas = new FakeCanvas();
		const { control, views, records } = ringSetup();
		Atomics.store(views.slots, Slot.FramePresented, 40);
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		canvas.dispatch('pointerdown', pointerEvent({ clientX: 20, clientY: 30 }));
		// A slow frame advances the presented frame before the next input write.
		Atomics.store(views.slots, Slot.FramePresented, 41);
		canvas.dispatch('pointermove', pointerEvent({ clientX: 25, clientY: 35 }));
		canvas.dispatch('pointerup', pointerEvent({ clientX: 25, clientY: 35, buttons: 0 }));
		capture.listen(false);
		records();
		const end = Atomics.load(views.slots, Slot.InputWrite);
		expect(end).toBeGreaterThanOrEqual(3);
		const frameAt = (index: number) =>
			views.inputInts[(index % INPUT_RING_EVENTS) * INPUT_EVENT_INTS + FIELD_FRAME] as number;
		expect(frameAt(end - 3)).toBe(40);
		expect(frameAt(end - 2)).toBe(41);
		expect(frameAt(end - 1)).toBe(41);
	});

	it('writes pointer lock changes and locked movement records', () => {
		const canvas = new FakeCanvas();
		const { control, records } = ringSetup();
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		document.pointerLockElement = canvas;
		document.dispatch('pointerlockchange');
		canvas.dispatch(
			'pointermove',
			pointerEvent({ clientX: 999, clientY: 999, movementX: 7, movementY: -3 }),
		);
		canvas.dispatch('pointerleave', pointerEvent({}));
		canvas.dispatch('wheel', {
			deltaX: 1,
			deltaY: 2,
			deltaMode: 0,
			shiftKey: true,
			ctrlKey: false,
			altKey: false,
			metaKey: false,
		});
		const keyA = KEY_CODES.indexOf('KeyA');
		window.dispatch('keydown', keyEvent('KeyA', { ctrlKey: true }));
		window.dispatch('keyup', keyEvent('KeyA', { ctrlKey: true }));
		document.pointerLockElement = null;
		document.dispatch('pointerlockchange');
		capture.listen(false);
		expect(records()).toEqual([
			`type=${EVENT_POINTER_LOCK} x=0 y=0 code=1 id=0 b=0 f=0`,
			`type=${EVENT_POINTER_MOVE} x=7 y=-3 code=0 id=5 b=1 f=${FLAG_LOCKED | FLAG_TOUCH | FLAG_PRIMARY}`,
			`type=${EVENT_WHEEL} x=1 y=2 code=0 id=0 b=0 f=${FLAG_SHIFT}`,
			`type=${EVENT_KEY_DOWN} x=0 y=0 code=${keyA} id=0 b=0 f=${FLAG_CONTROL}`,
			`type=${EVENT_KEY_UP} x=0 y=0 code=${keyA} id=0 b=0 f=${FLAG_CONTROL}`,
			`type=${EVENT_POINTER_LOCK} x=0 y=0 code=0 id=0 b=0 f=0`,
		]);
	});

	it('releases held pointers and keys when the page hides', () => {
		const canvas = new FakeCanvas();
		const { control, records } = ringSetup();
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		canvas.dispatch(
			'pointerdown',
			pointerEvent({ pointerId: 3, pointerType: 'mouse', clientX: 30, clientY: 40 }),
		);
		const keyW = KEY_CODES.indexOf('KeyW');
		window.dispatch('keydown', keyEvent('KeyW'));
		document.hidden = true;
		document.visibilityState = 'hidden';
		document.dispatch('visibilitychange');
		capture.listen(false);
		expect(records()).toEqual([
			`type=${EVENT_POINTER_DOWN} x=20 y=20 code=0 id=3 b=1 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_DOWN} x=0 y=0 code=${keyW} id=0 b=0 f=0`,
			`type=${EVENT_POINTER_UP} x=20 y=20 code=0 id=3 b=0 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_UP} x=0 y=0 code=${keyW} id=0 b=0 f=0`,
		]);
	});

	it('releases held input on window blur and pagehide', () => {
		const canvas = new FakeCanvas();
		const { control, records } = ringSetup();
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		canvas.dispatch(
			'pointerdown',
			pointerEvent({ pointerId: 3, pointerType: 'mouse', clientX: 20, clientY: 40 }),
		);
		window.dispatch('keydown', keyEvent('KeyW'));
		window.dispatch('blur', {});
		const keyW = KEY_CODES.indexOf('KeyW');
		expect(records()).toEqual([
			`type=${EVENT_POINTER_DOWN} x=10 y=20 code=0 id=3 b=1 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_DOWN} x=0 y=0 code=${keyW} id=0 b=0 f=0`,
			`type=${EVENT_POINTER_UP} x=10 y=20 code=0 id=3 b=0 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_UP} x=0 y=0 code=${keyW} id=0 b=0 f=0`,
		]);
		canvas.dispatch(
			'pointerdown',
			pointerEvent({ pointerId: 4, pointerType: 'mouse', clientX: 20, clientY: 40 }),
		);
		window.dispatch('keydown', keyEvent('KeyE'));
		window.dispatch('pagehide', {});
		expect(records()).toEqual([
			`type=${EVENT_POINTER_DOWN} x=10 y=20 code=0 id=4 b=1 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_DOWN} x=0 y=0 code=${KEY_CODES.indexOf('KeyE')} id=0 b=0 f=0`,
			`type=${EVENT_POINTER_UP} x=10 y=20 code=0 id=4 b=0 f=${FLAG_PRIMARY}`,
			`type=${EVENT_KEY_UP} x=0 y=0 code=${KEY_CODES.indexOf('KeyE')} id=0 b=0 f=0`,
		]);
		capture.listen(false);
	});

	it('wakes the gamepad read loop on connect and releases the pad on disconnect', () => {
		const canvas = new FakeCanvas();
		const { control, records } = ringSetup();
		const capture = captureInput(canvas as unknown as HostCanvasLike, control);
		capture.listen(true);
		expect(frames).toHaveLength(0);
		pads = [
			{
				index: 0,
				connected: true,
				buttons: [{ pressed: true, value: 1 }],
				axes: [0.5, 0, 0, 0],
			},
		];
		window.dispatch('gamepadconnected', {});
		expect(frames).toHaveLength(1);
		expect(records()).toEqual([
			`type=${EVENT_GAMEPAD_BUTTON} x=1 y=0 code=0 id=0 b=1 f=0`,
			`type=${EVENT_GAMEPAD_AXIS} x=0.5 y=0 code=0 id=0 b=0 f=0`,
		]);
		frames.shift()?.(0);
		expect(frames).toHaveLength(1);
		expect(records()).toEqual([]);
		pads = [];
		window.dispatch('gamepaddisconnected', {});
		frames.shift()?.(0);
		expect(records()).toEqual([
			`type=${EVENT_GAMEPAD_BUTTON} x=0 y=0 code=0 id=0 b=0 f=0`,
			`type=${EVENT_GAMEPAD_AXIS} x=0 y=0 code=0 id=0 b=0 f=0`,
		]);
		expect(frames).toHaveLength(0);
		capture.listen(false);
	});
});
