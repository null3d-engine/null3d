// The input host service, web side. It attaches the scene's DOM listeners and normalizes browser
// events into HostInputEvent records. Window blur and document visibility are lifecycle events;
// holding and releasing input state belongs to the input ring writer.

import { FLAG_ALT, FLAG_CONTROL, FLAG_META, FLAG_SHIFT } from '../../shared/control.ts';
import type {
	HostCanvasLike,
	HostGamepad,
	HostInput,
	HostInputEvent,
	HostPointerLockOptions,
} from '../types.ts';

const WHEEL_LINE = 16;
const WHEEL_PAGE = 100;

const doc = (): (Document & { pointerLockElement?: unknown }) | undefined =>
	(globalThis as { document?: Document }).document;
const win = (): Window | undefined => (globalThis as { window?: Window }).window;
const lockedTo = (canvas: HostCanvasLike): boolean =>
	doc()?.pointerLockElement === (canvas as unknown as Element);

const modifiersOf = (event: {
	shiftKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	metaKey?: boolean;
}): number =>
	(event.shiftKey ? FLAG_SHIFT : 0) |
	(event.ctrlKey ? FLAG_CONTROL : 0) |
	(event.altKey ? FLAG_ALT : 0) |
	(event.metaKey ? FLAG_META : 0);

const lockReason = (error: unknown): string =>
	(error instanceof Error
		? error.message
			? `${error.name}: ${error.message}`
			: error.name
		: String(error)
	).replace(/\.+$/, '');

const baseEvent = (
	kind: HostInputEvent['kind'],
	init: Partial<HostInputEvent> = {},
): HostInputEvent => ({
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
});

interface Listenable {
	addEventListener?(type: string, listener: (event: unknown) => void): void;
	removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

/** Makes the web input service. */
export function createWebInputService(): HostInput {
	return {
		observeScene(canvas: HostCanvasLike, listener: (event: HostInputEvent) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('an input listener must be a function.');
			const pointer =
				(kind: HostInputEvent['kind']) =>
				(raw: unknown): void => {
					const e = raw as PointerEvent;
					const locked = lockedTo(canvas);
					if (locked && kind === 'pointerleave') return;
					let x = e.clientX;
					let y = e.clientY;
					if (locked) {
						x = e.movementX;
						y = e.movementY;
					} else {
						const rect = canvas.getBoundingClientRect();
						x -= rect.left;
						y -= rect.top;
					}
					if (kind === 'pointerdown' && !locked) {
						try {
							canvas.setPointerCapture?.(e.pointerId);
						} catch {}
					}
					listener(
						baseEvent(kind, {
							pointerId: e.pointerId,
							pointerType:
								e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse',
							primary: e.isPrimary === true,
							x,
							y,
							movementX: e.movementX,
							movementY: e.movementY,
							button: e.button,
							buttons: e.buttons,
							modifiers: modifiersOf(e),
							locked,
						}),
					);
					if (kind === 'pointerup' || kind === 'pointercancel') {
						try {
							canvas.releasePointerCapture?.(e.pointerId);
						} catch {}
					}
				};
			const keyDown = (raw: unknown): void => {
				const e = raw as KeyboardEvent;
				const target = e.target as { tagName?: string; isContentEditable?: boolean } | null;
				const tag = String(target?.tagName ?? '').toUpperCase();
				if (target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
					return;
				listener(
					baseEvent('keydown', {
						key: String(e.code ?? ''),
						repeat: e.repeat === true,
						modifiers: modifiersOf(e),
					}),
				);
			};
			const keyUp = (raw: unknown): void => {
				const e = raw as KeyboardEvent;
				listener(baseEvent('keyup', { key: String(e.code ?? ''), modifiers: modifiersOf(e) }));
			};
			const wheel = (raw: unknown): void => {
				const e = raw as WheelEvent;
				const scale = e.deltaMode === 1 ? WHEEL_LINE : e.deltaMode === 2 ? WHEEL_PAGE : 1;
				listener(
					baseEvent('wheel', {
						wheelDeltaX: e.deltaX * scale,
						wheelDeltaY: e.deltaY * scale,
						modifiers: modifiersOf(e),
					}),
				);
			};
			const menu = (event: unknown): void => (event as Event).preventDefault();
			const move = pointer('pointermove');
			const down = pointer('pointerdown');
			const up = pointer('pointerup');
			const cancel = pointer('pointercancel');
			const leave = pointer('pointerleave');
			const canvasTarget = canvas as unknown as Listenable;
			const windowTarget = win() as unknown as Listenable | undefined;
			const documentTarget = doc() as unknown as Listenable | undefined;
			let observedLocked = lockedTo(canvas);
			const lockChange = (): void => {
				const next = lockedTo(canvas);
				if (next === observedLocked) return;
				observedLocked = next;
				listener(baseEvent('pointerlock', { locked: next }));
			};
			const handlers: [Listenable | undefined, string, (event: unknown) => void][] = [
				[canvasTarget, 'pointermove', move],
				[canvasTarget, 'pointerdown', down],
				[canvasTarget, 'pointerleave', leave],
				[canvasTarget, 'wheel', wheel],
				[canvasTarget, 'contextmenu', menu],
				[windowTarget, 'pointerup', up],
				[windowTarget, 'pointercancel', cancel],
				[windowTarget, 'keydown', keyDown],
				[windowTarget, 'keyup', keyUp],
				[documentTarget, 'pointerlockchange', lockChange],
			];
			for (const [target, type, handler] of handlers) target?.addEventListener?.(type, handler);
			return () => {
				for (const [target, type, handler] of handlers)
					target?.removeEventListener?.(type, handler);
			};
		},
		requestPointerLock(canvas: HostCanvasLike, options?: HostPointerLockOptions): Promise<void> {
			const document = doc();
			const element = canvas as unknown as HTMLCanvasElement;
			if (document?.pointerLockElement === (canvas as unknown as Element)) return Promise.resolve();
			if (typeof element.requestPointerLock !== 'function')
				return Promise.reject(new Error('the canvas cannot request a pointer lock'));
			return new Promise((resolve, reject) => {
				let settled = false;
				const finish = (reason?: string): void => {
					if (settled) return;
					settled = true;
					document?.removeEventListener?.('pointerlockchange', change);
					document?.removeEventListener?.('pointerlockerror', error);
					if (reason === undefined) resolve();
					else reject(new Error(reason.replace(/\.+$/, '')));
				};
				const change = (): void => {
					if (document?.pointerLockElement === (canvas as unknown as Element)) finish();
				};
				let promised = false;
				const error = (): void => {
					if (!promised) finish('the browser gave no reason');
				};
				document?.addEventListener?.('pointerlockchange', change);
				document?.addEventListener?.('pointerlockerror', error);
				try {
					const request: unknown = options?.unadjustedMovement
						? element.requestPointerLock({ unadjustedMovement: true } as never)
						: element.requestPointerLock();
					if (request instanceof Promise) {
						promised = true;
						request.then(
							() => finish(),
							(failure: unknown) => finish(lockReason(failure)),
						);
					}
				} catch (failure) {
					finish(lockReason(failure));
				}
			});
		},
		exitPointerLock(canvas: HostCanvasLike): void {
			void canvas;
			doc()?.exitPointerLock?.();
		},
		pointerLocked(canvas: HostCanvasLike): boolean {
			return lockedTo(canvas);
		},
		observePointerLock(canvas: HostCanvasLike, listener: (locked: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a pointer lock listener must be a function.');
			const document = doc();
			if (typeof document?.addEventListener !== 'function') {
				listener(false);
				return () => {};
			}
			let last = lockedTo(canvas);
			listener(last);
			const change = (): void => {
				const next = lockedTo(canvas);
				if (next !== last) {
					last = next;
					listener(next);
				}
			};
			document.addEventListener('pointerlockchange', change);
			return () => document.removeEventListener?.('pointerlockchange', change);
		},
		gamepads(): readonly HostGamepad[] {
			let pads: readonly (Gamepad | null)[] = [];
			try {
				pads =
					(
						globalThis as { navigator?: { getGamepads?(): readonly (Gamepad | null)[] } }
					).navigator?.getGamepads?.() ?? [];
			} catch {}
			const result: HostGamepad[] = [];
			for (let slot = 0; slot < 4; slot++) {
				const pad = pads.find((candidate) => candidate?.index === slot);
				if (!pad?.connected) {
					result.push({
						slot,
						connected: false,
						buttons: new Array<number>(17).fill(0),
						axes: new Array<number>(4).fill(0),
					});
					continue;
				}
				const buttons: number[] = [];
				for (let index = 0; index < 17; index++) {
					const button = pad.buttons?.[index];
					buttons.push(
						Number.isFinite(button?.value) ? (button?.value as number) : button?.pressed ? 1 : 0,
					);
				}
				const axes: number[] = [];
				for (let index = 0; index < 4; index++) {
					const value = pad.axes?.[index];
					axes.push(Number.isFinite(value) ? (value as number) : 0);
				}
				result.push({ slot, connected: true, buttons, axes });
			}
			return result;
		},
		observeGamepads(canvas: HostCanvasLike, listener: () => void): () => void {
			void canvas;
			if (typeof listener !== 'function')
				throw new TypeError('a gamepad listener must be a function.');
			const window = win();
			if (typeof window?.addEventListener !== 'function') return () => {};
			window.addEventListener('gamepadconnected', listener);
			window.addEventListener('gamepaddisconnected', listener);
			return () => {
				window.removeEventListener('gamepadconnected', listener);
				window.removeEventListener('gamepaddisconnected', listener);
			};
		},
	};
}

/** The shared web scene input service. */
export const sceneInput: HostInput = createWebInputService();
