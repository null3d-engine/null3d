// Gamepads on the page. While a gamepad is connected, the page reads every pad once per animation
// frame and writes each change of a button or an axis into the input ring. With no pad connected it
// reads nothing. When it stops, it releases every button and centers every stick in the sketch.

import { cancelFrame, requestFrame } from '../host/services/timers';
import type { HostGamepad } from '../host/types.ts';
import {
	EVENT_GAMEPAD_AXIS,
	EVENT_GAMEPAD_BUTTON,
	GAMEPAD_AXES,
	GAMEPAD_BUTTONS,
	GAMEPADS,
} from '../shared/control.ts';
import type { InputRing } from './input-ring.ts';

/** The smallest change of an analog value that is written, so a stick's noise at rest writes nothing. */
const VALUE_STEP = 0.01;
const BUTTON_PRESSED = 0.5;
const NONE: readonly never[] = [];

/** One pad reading, with its stable slot and normalized buttons and axes. */
export type PadReading = HostGamepad;

const moved = (value: number, written: number): boolean =>
	value !== written &&
	(Math.abs(value - written) >= VALUE_STEP || value === 0 || Math.abs(value) === 1);

export class GamepadWatch {
	private readonly pressed = new Uint8Array(GAMEPADS * GAMEPAD_BUTTONS);
	private readonly values = new Float32Array(GAMEPADS * GAMEPAD_BUTTONS);
	private readonly axes = new Float32Array(GAMEPADS * GAMEPAD_AXES);
	private readonly connected = new Uint8Array(GAMEPADS);
	private running = false;
	private request = 0;
	private unsubscribe: (() => void) | undefined;

	constructor(
		private readonly ring: InputRing,
		private readonly readPads: () => readonly (PadReading | null)[],
		private readonly observeChanges: (listener: () => void) => () => void,
	) {}

	private readonly tick = (): void => {
		this.request = 0;
		if (this.running && this.poll()) this.request = requestFrame(this.tick);
	};

	private readonly onConnection = (): void => {
		if (this.running && this.request === 0) this.tick();
	};

	start(): void {
		if (this.running) return;
		this.running = true;
		this.unsubscribe = this.observeChanges(this.onConnection);
		this.tick();
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		if (this.request !== 0) cancelFrame(this.request);
		this.request = 0;
		for (let pad = 0; pad < GAMEPADS; pad++) this.writePad(pad, NONE, NONE);
	}

	/** Reads every pad and writes what changed. Returns whether a pad is connected. */
	poll(): boolean {
		const pads = this.readPads();
		this.connected.fill(0);
		for (const pad of pads) {
			if (!pad?.connected || pad.slot < 0 || pad.slot >= GAMEPADS) continue;
			this.connected[pad.slot] = 1;
			this.writePad(pad.slot, pad.buttons, pad.axes);
		}
		let any = false;
		for (let pad = 0; pad < GAMEPADS; pad++) {
			if (this.connected[pad] === 1) any = true;
			else this.writePad(pad, NONE, NONE);
		}
		return any;
	}

	/**
	 * Writes each button and axis of a pad that changed. While the ring is busy, it writes only
	 * presses and releases: a value it leaves out stays different from the value written, so the
	 * next read writes it.
	 */
	private writePad(pad: number, buttons: readonly number[], axes: readonly number[]): void {
		const busy = this.ring.busy();
		for (let button = 0; button < GAMEPAD_BUTTONS; button++) {
			const value = buttons[button] ?? 0;
			const pressed = value >= BUTTON_PRESSED ? 1 : 0;
			const at = pad * GAMEPAD_BUTTONS + button;
			if (pressed === this.pressed[at] && (busy || !moved(value, this.values[at] as number)))
				continue;
			this.pressed[at] = pressed;
			this.values[at] = value;
			this.ring.write(EVENT_GAMEPAD_BUTTON, value, 0, button, pad, pressed, 0);
		}
		if (busy) return;
		for (let axis = 0; axis < GAMEPAD_AXES; axis++) {
			const value = axes[axis] ?? 0;
			const at = pad * GAMEPAD_AXES + axis;
			if (!moved(value, this.axes[at] as number)) continue;
			this.axes[at] = value;
			this.ring.write(EVENT_GAMEPAD_AXIS, value, 0, axis, pad, 0, 0);
		}
	}
}
