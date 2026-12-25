// The page side of input. Pointer, keyboard, wheel and gamepad events go into the input ring in the
// control block, where the sketch reads them at the start of its next frame. The page writes input
// only while the sketch runs. When the window loses focus, the page hides, a touch turns into a
// scroll, or the engine stops listening, every held key and button is released, so none stays down
// in the sketch. While the canvas holds the pointer lock, the host keeps the pointer still, so
// pointer records carry the mouse's movement in place of its position.

import { sceneInput } from '../host/services/input';
import { observeVisibility } from '../host/services/lifecycle';
import type { HostCanvasLike, HostInput, HostInputEvent } from '../host/types';
import {
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_LEAVE,
	EVENT_POINTER_LOCK,
	EVENT_POINTER_MOVE,
	EVENT_POINTER_UP,
	EVENT_WHEEL,
	FLAG_LOCKED,
	FLAG_PEN,
	FLAG_PRIMARY,
	FLAG_TOUCH,
} from '../shared/control';
import { KEY_CODES } from '../shared/key-codes';
import { GamepadWatch } from './gamepads';
import { HeldInput } from './held-input';
import { InputRing } from './input-ring';

export interface InputCapture {
	/** Starts or stops writing input. Stopping releases every held key and button first. */
	listen(on: boolean): void;
}

export interface InputCaptureOptions {
	readonly input?: HostInput;
	readonly visibility?: (listener: (hidden: boolean) => void) => () => void;
}

/** Watches the scene input, gamepads and visibility, and writes their input into the control block. */
export function captureInput(
	canvas: HostCanvasLike,
	control: ArrayBufferLike,
	options: InputCaptureOptions = {},
): InputCapture {
	const input = options.input ?? sceneInput;
	const visibility = options.visibility ?? observeVisibility;
	const ring = new InputRing(control);
	const held = new HeldInput();
	const gamepads = new GamepadWatch(
		ring,
		() => input.gamepads(),
		(listener) => input.observeGamepads(canvas, listener),
	);
	const keys = new Map(KEY_CODES.map((code, key) => [code, key]));
	const metaKeys = [keys.get('MetaLeft'), keys.get('MetaRight')];
	let locked = false;
	let listening = false;
	let stops: (() => void)[] = [];

	const writeKeyUp = (key: number) => ring.write(EVENT_KEY_UP, 0, 0, key, 0, 0, 0);
	const writeLock = (on: boolean) => {
		if (on === locked) return;
		locked = on;
		ring.write(EVENT_POINTER_LOCK, 0, 0, on ? 1 : 0, 0, 0, 0);
	};
	const releaseAll = () =>
		held.releaseAll(
			(id, x, y, button, flags) => ring.write(EVENT_POINTER_UP, x, y, button, id, 0, flags),
			writeKeyUp,
		);

	const onSceneEvent = (event: HostInputEvent): void => {
		if (!listening || event.kind === 'pointerlock') return;
		const pointerEvent = event.kind.startsWith('pointer');
		const isLocked = pointerEvent && (locked || event.locked);
		const flags =
			event.modifiers |
			(pointerEvent
				? (event.pointerType === 'touch'
						? FLAG_TOUCH
						: event.pointerType === 'pen'
							? FLAG_PEN
							: 0) |
					(event.primary ? FLAG_PRIMARY : 0) |
					(isLocked ? FLAG_LOCKED : 0)
				: 0);
		const x = isLocked ? event.movementX : event.x;
		const y = isLocked ? event.movementY : event.y;
		switch (event.kind) {
			case 'pointermove':
				if (!isLocked) held.pointerMove(event.pointerId, event.x, event.y);
				if (!ring.busy())
					ring.write(EVENT_POINTER_MOVE, x, y, event.button, event.pointerId, event.buttons, flags);
				break;
			case 'pointerdown':
				held.pointerDown(
					event.pointerId,
					isLocked ? 0 : event.x,
					isLocked ? 0 : event.y,
					event.button,
					flags,
				);
				ring.write(EVENT_POINTER_DOWN, x, y, event.button, event.pointerId, event.buttons, flags);
				break;
			case 'pointerup':
			case 'pointercancel':
				// A release of a pointer the scene never saw pressed belongs to the rest of the page.
				if (held.pointerUp(event.pointerId))
					ring.write(EVENT_POINTER_UP, x, y, event.button, event.pointerId, event.buttons, flags);
				break;
			case 'pointerleave':
				if (!isLocked)
					ring.write(
						EVENT_POINTER_LEAVE,
						x,
						y,
						event.button,
						event.pointerId,
						event.buttons,
						flags,
					);
				break;
			case 'wheel':
				if (!ring.busy())
					ring.write(EVENT_WHEEL, event.wheelDeltaX, event.wheelDeltaY, 0, 0, 0, flags);
				break;
			case 'keydown': {
				const key = keys.get(event.key);
				if (key !== undefined && held.keyDown(key))
					ring.write(EVENT_KEY_DOWN, 0, 0, key, 0, 0, flags);
				break;
			}
			case 'keyup': {
				// A key pressed in the sketch still releases there when focus moved to a text field meanwhile.
				const key = keys.get(event.key);
				if (key === undefined || !held.keyUp(key)) return;
				ring.write(EVENT_KEY_UP, 0, 0, key, 0, 0, flags);
				// On a Mac, the page sends no release of a key pressed while Cmd is down.
				if (metaKeys.includes(key)) held.releaseKeys(writeKeyUp);
				break;
			}
		}
	};

	return {
		listen(on) {
			if (on === listening) return;
			listening = on;
			if (on) {
				stops = [
					input.observeScene(canvas, onSceneEvent),
					input.observePointerLock(canvas, (next) => {
						if (listening) writeLock(next);
					}),
					visibility((hidden) => {
						if (hidden && listening) releaseAll();
					}),
				];
				gamepads.start();
				return;
			}
			releaseAll();
			writeLock(false);
			gamepads.stop();
			for (const stop of stops.splice(0)) stop();
		},
	};
}
