// The input host service, web side. It attaches the scene's DOM listeners and normalizes browser
// events into HostInputEvent records. Window blur and document visibility are lifecycle events;
// holding and releasing input state belongs to the input ring writer.

import { FLAG_ALT, FLAG_CONTROL, FLAG_META, FLAG_SHIFT } from '../../shared/control.ts';
import type {
	HostCanvasLike,
	HostGamepad,
	HostInput,
	HostInputEvent,
	HostPointerKind,
	HostPointerLockOptions,
} from '../types.ts';

const WHEEL_LINE = 16;
const WHEEL_PAGE = 100;
const GAMEPAD_BUTTONS = 17;
const GAMEPAD_AXES = 4;
const GAMEPAD_SLOTS = 4;

function modifiersOf(event: {
	readonly shiftKey?: boolean;
	readonly ctrlKey?: boolean;
	readonly altKey?: boolean;
	readonly metaKey?: boolean;
}): number {
	return (
		(event.shiftKey === true ? FLAG_SHIFT : 0) |
		(event.ctrlKey === true ? FLAG_CONTROL : 0) |
		(event.altKey === true ? FLAG_ALT : 0) |
		(event.metaKey === true ? FLAG_META : 0)
	);
}

function pointerTypeOf(value: unknown): HostPointerKind {
	return value === 'touch' ? 'touch' : value === 'pen' ? 'pen' : 'mouse';
}

function isEditableEventTarget(target: unknown): boolean {
	if (target === null || typeof target !== 'object') return false;
	const element = target as {
		readonly tagName?: unknown;
		readonly isContentEditable?: unknown;
	};
	const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
	return (
		tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable === true
	);
}

function browserDocument(): Document | undefined {
	return (globalThis as { document?: Document }).document;
}

function browserNavigator(): { getGamepads?(): readonly (Gamepad | null)[] } | undefined {
	return (globalThis as { navigator?: { getGamepads?(): readonly (Gamepad | null)[] } }).navigator;
}

function pointerLockedNow(canvas: HostCanvasLike): boolean {
	return browserDocument()?.pointerLockElement === (canvas as unknown as Element);
}

function baseEvent(
	kind: HostInputEvent['kind'],
	init: Partial<HostInputEvent> = {},
): HostInputEvent {
	return {
		kind,
		pointerId: 0,
		pointerType: 'mouse',
		primary: false,
		x: 0,
		y: 0,
		movementX: 0,
		movementY: 0,
		button: 0,
		buttons: 0,
		modifiers: 0,
		wheelDeltaX: 0,
		wheelDeltaY: 0,
		key: '',
		repeat: false,
		locked: false,
		...init,
	};
}

function emptyPad(slot: number): HostGamepad {
	return {
		slot,
		connected: false,
		buttons: new Array<number>(GAMEPAD_BUTTONS).fill(0),
		axes: new Array<number>(GAMEPAD_AXES).fill(0),
	};
}

/** Makes the web input service. */
export function createWebInputService(): HostInput {
	const sceneListener = (
		canvas: HostCanvasLike,
		listener: (event: HostInputEvent) => void,
	): (() => void) => {
		if (typeof listener !== 'function')
			throw new TypeError('an input listener must be a function.');
		const win = (globalThis as { window?: Window }).window;
		const emit = (event: HostInputEvent): void => listener(event);
		const pointer =
			(kind: HostInputEvent['kind']) =>
			(raw: Event): void => {
				const event = raw as PointerEvent;
				const locked = pointerLockedNow(canvas);
				if (kind === 'pointerleave' && locked) return;
				let x = Number(event.clientX ?? 0);
				let y = Number(event.clientY ?? 0);
				if (locked) {
					x = Number(event.movementX ?? 0);
					y = Number(event.movementY ?? 0);
				} else {
					try {
						const rect = canvas.getBoundingClientRect();
						x -= rect.left;
						y -= rect.top;
					} catch {
						// Keep viewport coordinates when a test canvas has no rectangle.
					}
				}
				if (kind === 'pointerdown' && !locked && typeof canvas.setPointerCapture === 'function') {
					try {
						canvas.setPointerCapture(event.pointerId);
					} catch {
						// The pointer is no longer active.
					}
				}
				emit(
					baseEvent(kind, {
						pointerId: Number(event.pointerId ?? 0),
						pointerType: pointerTypeOf(event.pointerType),
						primary: event.isPrimary === true,
						x,
						y,
						movementX: Number(event.movementX ?? 0),
						movementY: Number(event.movementY ?? 0),
						button: Number(event.button ?? 0),
						buttons: Number(event.buttons ?? 0),
						modifiers: modifiersOf(event),
						locked,
					}),
				);
				if (
					(kind === 'pointerup' || kind === 'pointercancel') &&
					typeof canvas.releasePointerCapture === 'function'
				) {
					try {
						canvas.releasePointerCapture(event.pointerId);
					} catch {
						// The pointer was already released.
					}
				}
			};
		const onKeyDown = (raw: Event): void => {
			const event = raw as KeyboardEvent;
			if (isEditableEventTarget(event.target)) return;
			emit(
				baseEvent('keydown', {
					key: String(event.code ?? ''),
					repeat: event.repeat === true,
					modifiers: modifiersOf(event),
				}),
			);
		};
		const onKeyUp = (raw: Event): void => {
			const event = raw as KeyboardEvent;
			emit(
				baseEvent('keyup', {
					key: String(event.code ?? ''),
					modifiers: modifiersOf(event),
				}),
			);
		};
		const onWheel = (raw: Event): void => {
			const event = raw as WheelEvent;
			const scale = event.deltaMode === 1 ? WHEEL_LINE : event.deltaMode === 2 ? WHEEL_PAGE : 1;
			emit(
				baseEvent('wheel', {
					wheelDeltaX: Number(event.deltaX ?? 0) * scale,
					wheelDeltaY: Number(event.deltaY ?? 0) * scale,
					modifiers: modifiersOf(event),
				}),
			);
		};
		const onContextMenu = (event: Event): void => event.preventDefault();
		const onMove = pointer('pointermove');
		const onDown = pointer('pointerdown');
		const onUp = pointer('pointerup');
		const onCancel = pointer('pointercancel');
		const onLeave = pointer('pointerleave');
		type EventTargetLike = {
			addEventListener?: (type: string, listener: (event: Event) => void) => void;
		};
		const add = (
			target: EventTargetLike | undefined,
			type: string,
			handler: (event: Event) => void,
		): void => {
			target?.addEventListener?.(type, handler);
		};
		const canvasTarget = canvas as unknown as EventTargetLike;
		const windowTarget = win as unknown as EventTargetLike | undefined;
		add(canvasTarget, 'pointermove', onMove);
		add(canvasTarget, 'pointerdown', onDown);
		add(canvasTarget, 'pointerleave', onLeave);
		add(canvasTarget, 'wheel', onWheel);
		add(canvasTarget, 'contextmenu', onContextMenu);
		add(windowTarget, 'pointerup', onUp);
		add(windowTarget, 'pointercancel', onCancel);
		add(windowTarget, 'keydown', onKeyDown);
		add(windowTarget, 'keyup', onKeyUp);
		return () => {
			canvas.removeEventListener('pointermove', onMove as unknown as (event: unknown) => void);
			canvas.removeEventListener('pointerdown', onDown as unknown as (event: unknown) => void);
			canvas.removeEventListener('pointerleave', onLeave as unknown as (event: unknown) => void);
			canvas.removeEventListener('wheel', onWheel as unknown as (event: unknown) => void);
			canvas.removeEventListener(
				'contextmenu',
				onContextMenu as unknown as (event: unknown) => void,
			);
			win?.removeEventListener('pointerup', onUp);
			win?.removeEventListener('pointercancel', onCancel);
			win?.removeEventListener('keydown', onKeyDown);
			win?.removeEventListener('keyup', onKeyUp);
		};
	};

	return {
		observeScene: sceneListener,
		requestPointerLock(canvas: HostCanvasLike, options?: HostPointerLockOptions): Promise<void> {
			// Rejects with the platform reason; page/pointer-lock.ts turns a refusal into EngineError E1425.
			const doc = browserDocument();
			const element = canvas as unknown as HTMLCanvasElement;
			if (doc?.pointerLockElement === (canvas as unknown as Element)) return Promise.resolve();
			if (typeof element.requestPointerLock !== 'function')
				return Promise.reject(new Error('the canvas cannot request a pointer lock'));
			return new Promise((resolve, reject) => {
				let settled = false;
				const finish = (reason?: string): void => {
					if (settled) return;
					settled = true;
					doc?.removeEventListener?.('pointerlockchange', onChange);
					doc?.removeEventListener?.('pointerlockerror', onError);
					if (reason === undefined) resolve();
					else reject(new Error(reason.replace(/\.+$/, '')));
				};
				const onChange = (): void => {
					if (doc?.pointerLockElement === (canvas as unknown as Element)) finish();
				};
				let promised = false;
				const onError = (): void => {
					if (!promised) finish('the browser gave no reason');
				};
				doc?.addEventListener?.('pointerlockchange', onChange);
				doc?.addEventListener?.('pointerlockerror', onError);
				try {
					const request: unknown =
						options?.unadjustedMovement === true
							? element.requestPointerLock({ unadjustedMovement: true } as never)
							: element.requestPointerLock();
					if (request instanceof Promise) {
						promised = true;
						request.then(
							() => finish(),
							(error: unknown) =>
								finish(
									error instanceof Error
										? `${error.name}: ${error.message}`.replace(/\.+$/, '')
										: String(error),
								),
						);
					}
				} catch (error) {
					finish(String(error instanceof Error ? error.message : error));
				}
			});
		},
		exitPointerLock(canvas: HostCanvasLike): void {
			void canvas;
			browserDocument()?.exitPointerLock?.();
		},
		pointerLocked(canvas: HostCanvasLike): boolean {
			return pointerLockedNow(canvas);
		},
		observePointerLock(canvas: HostCanvasLike, listener: (locked: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a pointer lock listener must be a function.');
			const doc = browserDocument();
			if (
				typeof doc?.addEventListener !== 'function' ||
				typeof doc?.removeEventListener !== 'function'
			) {
				listener(false);
				return () => {};
			}
			let last = pointerLockedNow(canvas);
			listener(last);
			const onChange = (): void => {
				const next = pointerLockedNow(canvas);
				if (next === last) return;
				last = next;
				listener(next);
			};
			doc.addEventListener('pointerlockchange', onChange);
			return () => doc.removeEventListener?.('pointerlockchange', onChange);
		},
		gamepads(): readonly HostGamepad[] {
			const nav = browserNavigator();
			let pads: readonly (Gamepad | null)[] = [];
			try {
				pads = typeof nav?.getGamepads === 'function' ? (nav.getGamepads() ?? []) : [];
			} catch {
				pads = [];
			}
			const result: HostGamepad[] = [];
			for (let slot = 0; slot < GAMEPAD_SLOTS; slot++) {
				const pad = pads.find((candidate) => candidate !== null && candidate.index === slot);
				if (pad === null || pad === undefined || pad.connected !== true) {
					result.push(emptyPad(slot));
					continue;
				}
				const buttons: number[] = [];
				for (let i = 0; i < GAMEPAD_BUTTONS; i++) {
					const button = pad.buttons?.[i];
					buttons.push(
						typeof button?.value === 'number' && Number.isFinite(button.value)
							? button.value
							: button?.pressed === true
								? 1
								: 0,
					);
				}
				const axes: number[] = [];
				for (let i = 0; i < GAMEPAD_AXES; i++) {
					const value = pad.axes?.[i];
					axes.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
				}
				result.push({ slot, connected: true, buttons, axes });
			}
			return result;
		},
		observeGamepads(canvas: HostCanvasLike, listener: () => void): () => void {
			void canvas;
			if (typeof listener !== 'function')
				throw new TypeError('a gamepad listener must be a function.');
			const win = (globalThis as { window?: Window }).window;
			if (
				typeof win?.addEventListener !== 'function' ||
				typeof win?.removeEventListener !== 'function'
			)
				return () => {};
			win.addEventListener('gamepadconnected', listener);
			win.addEventListener('gamepaddisconnected', listener);
			return () => {
				win.removeEventListener('gamepadconnected', listener);
				win.removeEventListener('gamepaddisconnected', listener);
			};
		},
	};
}
