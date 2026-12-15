// The input host service, native side. Events and readings come from the native input hook group;
// without it the neutral defaults apply (no events, no pads, pointer lock refused).

import { isNativeSceneCanvas } from '../canvas.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type {
	HostCanvasLike,
	HostGamepad,
	HostInput,
	HostInputEvent,
	HostPointerLockOptions,
} from '../types.ts';

function sceneToken(canvas: HostCanvasLike): number {
	const token = canvas.hostToken;
	if (!isNativeSceneCanvas(canvas) || token === undefined || token <= 0)
		throw new Error('null3D: only the native scene canvas has host input services in A2.');
	return token;
}

function emptyGamepad(slot: number): HostGamepad {
	return {
		slot,
		connected: false,
		buttons: new Array<number>(17).fill(0),
		axes: new Array<number>(4).fill(0),
	};
}

function sanitizeGamepad(raw: HostGamepad, index: number): HostGamepad {
	const buttons: number[] = [];
	for (let i = 0; i < 17; i++) {
		const value = raw?.buttons?.[i];
		buttons.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
	}
	const axes: number[] = [];
	for (let i = 0; i < 4; i++) {
		const value = raw?.axes?.[i];
		axes.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
	}
	const slot =
		typeof raw?.slot === 'number' && Number.isInteger(raw.slot) && raw.slot >= 0 && raw.slot < 4
			? raw.slot
			: index;
	return { slot, connected: raw?.connected === true, buttons, axes };
}

/** Makes the native input service over the native input hooks. */
export function createNativeInputService(): HostInput {
	return {
		observeScene(canvas: HostCanvasLike, listener: (event: HostInputEvent) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('an input listener must be a function.');
			const token = sceneToken(canvas);
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observeScene(token, listener);
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		async requestPointerLock(
			canvas: HostCanvasLike,
			options?: HostPointerLockOptions,
		): Promise<void> {
			const token = sceneToken(canvas);
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined)
				return Promise.reject(
					new Error('null3D: pointer lock is not supported by the native host.'),
				);
			return new Promise<void>((resolve, reject) => {
				try {
					hooks.requestPointerLock(
						token,
						options === undefined ? undefined : { ...options },
						() => resolve(),
						(error) => reject(new Error(String(error))),
					);
				} catch (error) {
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		},
		exitPointerLock(canvas: HostCanvasLike): void {
			const token = sceneToken(canvas);
			nativeHostHooks()?.input?.exitPointerLock(token);
		},
		pointerLocked(canvas: HostCanvasLike): boolean {
			const token = sceneToken(canvas);
			return nativeHostHooks()?.input?.pointerLocked(token) === true;
		},
		observePointerLock(canvas: HostCanvasLike, listener: (locked: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a pointer lock listener must be a function.');
			const token = sceneToken(canvas);
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) {
				listener(false);
				return () => {};
			}
			let last = hooks.pointerLocked(token) === true;
			listener(last);
			const unsubscribe = hooks.observePointerLock(token, (locked) => {
				const next = locked === true;
				if (next === last) return;
				last = next;
				listener(next);
			});
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		gamepads(): readonly HostGamepad[] {
			const result: HostGamepad[] = [
				emptyGamepad(0),
				emptyGamepad(1),
				emptyGamepad(2),
				emptyGamepad(3),
			];
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return result;
			const pads = hooks.gamepads();
			if (!Array.isArray(pads)) return result;
			for (let index = 0; index < pads.length && index < 4; index++) {
				const pad = pads[index];
				if (pad === null || pad === undefined) continue;
				const sanitized = sanitizeGamepad(pad, index);
				if (sanitized.slot >= 0 && sanitized.slot < 4) result[sanitized.slot] = sanitized;
			}
			return result;
		},
		observeGamepads(canvas: HostCanvasLike, listener: () => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a gamepad listener must be a function.');
			const token = sceneToken(canvas);
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observeGamepads(token, listener);
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
	};
}

/** The shared native scene input service. */
export const sceneInput: HostInput = createNativeInputService();
